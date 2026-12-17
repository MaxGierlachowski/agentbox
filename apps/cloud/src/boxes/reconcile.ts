import type { BoxCallback, BoxSize, BoxState, Location } from "@workspace/cloud-contract"
import {
  boxes,
  claimTokens,
  customers,
  jobs,
  loginTokens,
  sessions,
  subscriptions,
  systemState,
  users,
  webauthnChallenges,
} from "@workspace/cloud-db"
import { and, eq, inArray, isNotNull, isNull, lt, lte, ne, notInArray, or, sql } from "drizzle-orm"
import { signClaimToken } from "../claim"
import type { Ctx } from "../ctx"
import { newId, randomToken, sha256Hex } from "../lib/crypto"
import { pruneRateLimits } from "../lib/rate-limit"
import { buildCloudInit } from "../provider/cloud-init"
import { BOX_LABEL, boxLabels, ROLE_LABEL, type ServerStatus } from "../provider/types"
import { setBoxState, subscriptionForBox } from "./service"
import {
  type BoxRow,
  CANCELED_RETENTION_MS,
  callbackState,
  entitlement,
  FAILED_MESSAGES,
  type JobKind,
  planBox,
} from "./state"

export const MAX_ATTEMPTS = 3
export const BACKOFF_BASE_MS = 30_000
export const JOB_LOCK_MS = 2 * 60_000
export const JANITOR_EVERY_MS = 10 * 60_000
/** Fake mode: seconds a box spends in booting and converging before the simulated callback. */
export const FAKE_CALLBACK_DELAY_MS = 10_000

const LOOKUP_STATES: BoxState[] = ["provisioning", "booting", "converging", "ready"]

/** A job error that must not be retried. */
export class PermanentError extends Error {}

// ---- operational state ---------------------------------------------------------------------

export async function readSystem(ctx: Ctx, key: string) {
  const row = await ctx.db.query.systemState.findFirst({ where: eq(systemState.key, key) })
  return row?.value ?? null
}

async function writeSystem(ctx: Ctx, key: string, value: string) {
  await ctx.db
    .insert(systemState)
    .values({ key, value, updatedAt: ctx.now() })
    .onConflictDoUpdate({ target: systemState.key, set: { value, updatedAt: ctx.now() } })
}

// ---- box callback --------------------------------------------------------------------------

/** Applies a box callback (ADR 0016) or its fake-mode simulation. */
export async function applyCallback(ctx: Ctx, box: BoxRow, cb: Omit<BoxCallback, "box_id">) {
  const now = ctx.now()
  const next = callbackState(box.state as BoxState, cb.healthy)
  await setBoxState(ctx, box, next.state, {
    version: cb.version,
    endpointId: cb.endpoint_id || box.endpointId,
    healthy: cb.healthy,
    onboardingComplete: cb.onboarding_complete,
    aiConnected: cb.ai_connected ?? box.aiConnected,
    setupClaimed: true,
    lastSeenAt: now,
  })
  if (!box.setupClaimed) {
    await ctx.db
      .update(claimTokens)
      .set({ usedAt: now })
      .where(and(eq(claimTokens.boxId, box.id), isNull(claimTokens.usedAt)))
  }
}

// ---- jobs ----------------------------------------------------------------------------------

async function hasOpenJob(ctx: Ctx, boxId: string) {
  const [row] = await ctx.db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.boxId, boxId), isNull(jobs.doneAt)))
    .limit(1)
  return Boolean(row)
}

export async function enqueueJob(ctx: Ctx, boxId: string, kind: JobKind, payload: object = {}) {
  await ctx.db.insert(jobs).values({
    id: newId("job"),
    kind,
    boxId,
    payload: JSON.stringify(payload),
    runAt: ctx.now(),
    createdAt: ctx.now(),
  })
}

async function loadBox(ctx: Ctx, id: string) {
  return (await ctx.db.query.boxes.findFirst({ where: eq(boxes.id, id) })) ?? null
}

async function runCreate(ctx: Ctx, box: BoxRow) {
  if (box.state !== "provisioning" || box.desiredState === "deleted" || box.providerServerId) return
  const provider = ctx.provider()
  // Adopt a server that an earlier, interrupted attempt created.
  const [existing] = (await provider.listByLabel(boxLabels(box.id))).filter(
    (s) => s.status !== "deleting",
  )
  if (existing) {
    await ctx.db.update(boxes).set({ providerServerId: existing.id }).where(eq(boxes.id, box.id))
    return
  }
  const key = await ctx.claimKey()
  if (!key) throw new PermanentError("claim signing key missing")
  const [user] = await ctx.db
    .select({ id: users.id, email: users.email })
    .from(customers)
    .innerJoin(users, eq(users.id, customers.userId))
    .where(eq(customers.id, box.customerId))
    .limit(1)
  if (!user) throw new PermanentError("box owner missing")

  const claim = await signClaimToken(key, {
    issuer: ctx.cfg.appUrl,
    boxId: box.id,
    userId: user.id,
    email: user.email,
    now: ctx.now(),
  })
  const callbackToken = randomToken()
  await ctx.db.insert(claimTokens).values({
    jti: claim.jti,
    boxId: box.id,
    userId: user.id,
    createdAt: ctx.now(),
    expiresAt: claim.expiresAt,
  })
  await ctx.db
    .update(boxes)
    .set({ callbackTokenHash: await sha256Hex(callbackToken) })
    .where(eq(boxes.id, box.id))
  const userData = buildCloudInit({
    boxId: box.id,
    appUrl: ctx.cfg.appUrl,
    claimToken: claim.token,
    claimPublicKey: key.publicKey,
    callbackToken,
    edgeEndpointId: "",
    edgePublicKey: "",
  })
  const server = await provider.create({
    boxId: box.id,
    name: box.name,
    location: box.location as Location,
    size: box.size as BoxSize,
    userData,
  })
  await ctx.db.update(boxes).set({ providerServerId: server.id }).where(eq(boxes.id, box.id))
  await ctx.boxEvent(box.id, "provider", "server created")
}

async function runJob(ctx: Ctx, kind: JobKind, box: BoxRow, payload: { target?: BoxState }) {
  const provider = ctx.provider()
  switch (kind) {
    case "create":
      return runCreate(ctx, box)
    case "start":
      if (!box.providerServerId) return
      await provider.start(box.providerServerId)
      await setBoxState(ctx, box, "booting", { healthy: false })
      return
    case "stop":
      if (box.providerServerId) await provider.stop(box.providerServerId)
      await setBoxState(ctx, box, payload.target === "suspended" ? "suspended" : "stopped", {
        healthy: false,
      })
      return
    case "destroy":
      if (box.providerServerId) await provider.destroy(box.providerServerId)
      await ctx.db
        .update(boxes)
        .set({ providerServerId: null, callbackTokenHash: null })
        .where(eq(boxes.id, box.id))
      if (box.desiredState === "deleted") await setBoxState(ctx, box, "deleted")
      return
  }
}

/** Runs due jobs: lock, execute, retry with backoff, give up after MAX_ATTEMPTS. */
export async function runJobs(ctx: Ctx, limit = 20) {
  const now = ctx.now()
  const due = await ctx.db
    .select()
    .from(jobs)
    .where(
      and(
        isNull(jobs.doneAt),
        lte(jobs.runAt, now),
        or(isNull(jobs.lockedUntil), lt(jobs.lockedUntil, now)),
      ),
    )
    .orderBy(jobs.runAt)
    .limit(limit)
  for (const job of due) {
    const [locked] = await ctx.db
      .update(jobs)
      .set({ lockedUntil: now + JOB_LOCK_MS })
      .where(and(eq(jobs.id, job.id), or(isNull(jobs.lockedUntil), lt(jobs.lockedUntil, now))))
      .returning({ id: jobs.id })
    if (!locked) continue
    const box = await loadBox(ctx, job.boxId)
    try {
      if (box) await runJob(ctx, job.kind as JobKind, box, JSON.parse(job.payload))
      await ctx.db
        .update(jobs)
        .set({ doneAt: ctx.now(), outcome: "done", lockedUntil: null })
        .where(eq(jobs.id, job.id))
    } catch (err) {
      const attempts = job.attempts + 1
      const permanent = err instanceof PermanentError
      const message = (err instanceof Error ? err.message : String(err)).slice(0, 300)
      console.warn("job failed", job.kind, job.boxId, attempts, message)
      if (attempts >= MAX_ATTEMPTS || permanent) {
        await ctx.db
          .update(jobs)
          .set({
            attempts,
            lastError: message,
            doneAt: ctx.now(),
            outcome: "failed",
            lockedUntil: null,
          })
          .where(eq(jobs.id, job.id))
        if (box)
          await setBoxState(ctx, box, "failed", { error: FAILED_MESSAGES[job.kind as JobKind] })
      } else {
        await ctx.db
          .update(jobs)
          .set({
            attempts,
            lastError: message,
            lockedUntil: null,
            runAt: ctx.now() + BACKOFF_BASE_MS * 2 ** (attempts - 1),
          })
          .where(eq(jobs.id, job.id))
      }
    }
  }
}

// ---- reconcile -----------------------------------------------------------------------------

/** Plans every live box and applies the plan (state changes now, provider work as jobs). */
export async function reconcileBoxes(ctx: Ctx) {
  const rows = await ctx.db
    .select({ box: boxes, abuse: customers.abuseFlag })
    .from(boxes)
    .innerJoin(customers, eq(customers.id, boxes.customerId))
    .where(
      and(
        ne(boxes.state, "deleted"),
        or(ne(boxes.state, "failed"), eq(boxes.desiredState, "deleted")),
      ),
    )
  const now = ctx.now()
  for (const { box, abuse } of rows) {
    if (await hasOpenJob(ctx, box.id)) continue
    const sub = await subscriptionForBox(ctx, box.id)
    let server: { status: ServerStatus } | null | undefined
    if (box.providerServerId && LOOKUP_STATES.includes(box.state as BoxState)) {
      server = await ctx
        .provider()
        .get(box.providerServerId)
        .catch(() => undefined)
    }
    const plan = planBox({ box, entitlement: entitlement(sub, now, abuse), server, now })
    if (plan.state) await setBoxState(ctx, box, plan.state, plan.error ? { error: plan.error } : {})
    if (plan.job) await enqueueJob(ctx, box.id, plan.job.kind, { target: plan.job.target })
  }
}

/** Fake mode: play the box's part (callback converging, then ready and claimed). */
export async function simulateCallbacks(ctx: Ctx) {
  const now = ctx.now()
  const rows = await ctx.db
    .select()
    .from(boxes)
    .where(
      and(
        inArray(boxes.state, ["booting", "converging"]),
        lte(boxes.stateChangedAt, now - FAKE_CALLBACK_DELAY_MS),
        ne(boxes.desiredState, "deleted"),
      ),
    )
  for (const box of rows) {
    await applyCallback(ctx, box, {
      version: "0.0.0-fake",
      healthy: box.state === "converging",
      onboarding_complete: box.onboardingComplete,
      endpoint_id: box.endpointId ?? "",
    })
  }
}

// ---- janitor -------------------------------------------------------------------------------

export async function janitor(ctx: Ctx) {
  const now = ctx.now()
  const provider = ctx.provider()
  // Provider servers with our label but no matching registry row are deleted.
  const servers = await provider.listByLabel({ [ROLE_LABEL]: "box" })
  for (const server of servers) {
    const boxId = server.labels[BOX_LABEL]
    const box = boxId ? await loadBox(ctx, boxId) : null
    const orphan =
      !box ||
      box.state === "deleted" ||
      (box.providerServerId !== server.id && !["requested", "provisioning"].includes(box.state))
    if (orphan && server.status !== "deleting") {
      await provider.destroy(server.id).catch(() => console.warn("janitor: destroy failed"))
      await ctx.audit("janitor.orphan_server_deleted", null, server.id)
    }
  }
  // Canceled subscriptions keep the disk for 30 days, then the box is destroyed.
  const expired = await ctx.db
    .select({ boxId: subscriptions.boxId })
    .from(subscriptions)
    .where(
      and(
        inArray(subscriptions.status, ["canceled", "unpaid"]),
        lt(subscriptions.statusChangedAt, now - CANCELED_RETENTION_MS),
        isNotNull(subscriptions.boxId),
      ),
    )
  const ids = expired.map((e) => e.boxId as string)
  if (ids.length) {
    await ctx.db
      .update(boxes)
      .set({ desiredState: "deleted", updatedAt: now })
      .where(and(inArray(boxes.id, ids), inArray(boxes.state, ["suspended", "stopped", "failed"])))
  }
  // Expired auth material and old jobs.
  await ctx.db.delete(webauthnChallenges).where(lt(webauthnChallenges.expiresAt, now - 60 * 60_000))
  await ctx.db.delete(loginTokens).where(lt(loginTokens.expiresAt, now - 24 * 60 * 60_000))
  await ctx.db.delete(sessions).where(lt(sessions.expiresAt, now))
  await ctx.db
    .delete(jobs)
    .where(and(isNotNull(jobs.doneAt), lt(jobs.doneAt, now - 7 * 24 * 60 * 60_000)))
  await pruneRateLimits(ctx)
}

// ---- the tick ------------------------------------------------------------------------------

/** One reconciler pass. Returns whether boxes are still moving (worth another tick soon). */
export async function tick(ctx: Ctx): Promise<{ busy: boolean }> {
  const now = ctx.now()
  await writeSystem(ctx, "last_cron_at", String(now))
  await reconcileBoxes(ctx)
  await runJobs(ctx)
  if (ctx.provider().kind === "fake") await simulateCallbacks(ctx)
  const lastJanitor = Number((await readSystem(ctx, "last_janitor_at")) ?? 0)
  if (now - lastJanitor >= JANITOR_EVERY_MS) {
    await writeSystem(ctx, "last_janitor_at", String(now))
    await janitor(ctx).catch((err) => console.warn("janitor failed", String(err).slice(0, 200)))
  }
  const [moving] = await ctx.db
    .select({ n: sql<number>`count(*)` })
    .from(boxes)
    .where(
      notInArray(boxes.state, ["requested", "ready", "stopped", "suspended", "failed", "deleted"]),
    )
  const [open] = await ctx.db
    .select({ n: sql<number>`count(*)` })
    .from(jobs)
    .where(isNull(jobs.doneAt))
  return { busy: (moving?.n ?? 0) + (open?.n ?? 0) > 0 }
}
