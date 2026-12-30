import type { BackendId, BoxCallback, BoxSize, BoxState, Location } from "@workspace/cloud-contract"
import {
  boxEvents,
  boxes,
  browserSignIns,
  claimTokens,
  customers,
  googleRequests,
  jobs,
  oidcFlows,
  sessions,
  systemState,
  users,
} from "@workspace/cloud-db"
import {
  and,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm"
import {
  closeCheckout,
  resyncSubscriptions,
  sendTrialReminders,
  settleCheckouts,
  syncSubscription,
} from "../billing/service"
import { signClaimToken } from "../claim"
import type { Ctx } from "../ctx"
import { edgeFor } from "../edge"
import { newId, randomToken, sha256Hex } from "../lib/crypto"
import { sendMail } from "../lib/mail"
import { pruneRateLimits } from "../lib/rate-limit"
import { buildCloudInit } from "../provider/cloud-init"
import {
  BOX_LABEL,
  type BoxProvider,
  boxLabels,
  NoCapacityError,
  ROLE_LABEL,
  type Server,
  type ServerStatus,
} from "../provider/types"
import { releaseBox } from "./delete"
import { boxTemplate, REBUILD, setBoxState, subscriptionForBox, UserError } from "./service"
import {
  type BoxRow,
  CANCELED_RETENTION_MS,
  callbackState,
  entitlement,
  FAILED_MESSAGES,
  isSilent,
  type JobKind,
  planBox,
  RESTARTING,
  type SubscriptionRow,
  TRYING_MESSAGES,
} from "./state"

/** Only a build gives up (after about 35 minutes); start, stop and destroy retry until they work. */
export const MAX_CREATE_ATTEMPTS = 8
export const BACKOFF_BASE_MS = 30_000
export const BACKOFF_MAX_MS = 10 * 60_000
/** How often a paid box asks for a free server while there is none. */
export const FULL_RETRY_MS = 60_000
/** A system that ignores the shutdown request loses its power after this time. */
export const POWER_OFF_AFTER_MS = 2 * 60_000
export const STOP_POLL_MS = 5_000
/** Requested boxes nobody paid for give their name back. */
export const UNPAID_RETENTION_MS = 7 * 24 * 60 * 60_000
export const JOB_LOCK_MS = 2 * 60_000
export const JANITOR_EVERY_MS = 10 * 60_000
/** Fake mode: seconds a box spends in booting and converging before the simulated callback. */
export const FAKE_CALLBACK_DELAY_MS = 10_000
const FAKE_REPORT_EVERY_MS = 5 * 60_000
/** After an outage of ours the boxes get this long to report again before we call them silent. */
const OUTAGE_MS = 5 * 60_000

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

/** The box as it is now, unless its server was replaced since it reported. */
async function sameServer(ctx: Ctx, box: BoxRow) {
  const current = await loadBox(ctx, box.id)
  return current?.callbackTokenHash === box.callbackTokenHash ? current : null
}

const isSimulated = (ctx: Ctx, box: BoxRow) =>
  ctx.backends().get(ctx.backendOf(box))?.kind === "fake"

/** Applies a box callback (ADR 0016) or its fake-mode simulation. */
export async function applyCallback(ctx: Ctx, box: BoxRow, cb: Omit<BoxCallback, "box_id">) {
  const now = ctx.now()
  // Without the claim the edge gets no access: such a box would be ready, but never open.
  const reachable =
    isSimulated(ctx, box) || Boolean(cb.edge_trusted && (cb.endpoint_id || box.endpointId))
  const next = callbackState(box.state as BoxState, cb.healthy && reachable)
  const applied = await setBoxState(ctx, box, next, {
    version: cb.version,
    endpointId: cb.endpoint_id || box.endpointId,
    edgeTrusted: cb.edge_trusted ?? false,
    healthy: cb.healthy,
    onboardingComplete: cb.onboarding_complete,
    aiConnected: cb.ai_connected ?? box.aiConnected,
    setupInApp: cb.setup_in_app ?? false,
    membersInBox: cb.members_in_box ?? false,
    setupClaimed: true,
    lastSeenAt: now,
  })
  if (!applied) {
    const moved = await sameServer(ctx, box)
    if (moved) await applyCallback(ctx, moved, cb)
    return
  }
  if (!box.setupClaimed) {
    await ctx.db
      .update(claimTokens)
      .set({ usedAt: now })
      .where(and(eq(claimTokens.boxId, box.id), isNull(claimTokens.usedAt)))
  }
}

/** A new box tells what it installs, for the progress page. */
export async function applyInstallStep(ctx: Ctx, box: BoxRow, step: string): Promise<void> {
  if (!["provisioning", "booting", "converging"].includes(box.state) || box.readyAt) return
  // The box can be faster than the provider's answer to our create call: that one has to come first.
  if (box.providerServerId && !(await setBoxState(ctx, box, "converging"))) {
    const moved = await sameServer(ctx, box)
    if (moved) await applyInstallStep(ctx, moved, step)
    return
  }
  await ctx.boxEvent(box.id, "install", step)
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

/** Queues a job unless the box already has an open one (unique index `jobs_open_box_idx`). */
export async function enqueueJob(ctx: Ctx, boxId: string, kind: JobKind, payload: object = {}) {
  await ctx.db
    .insert(jobs)
    .values({
      id: newId("job"),
      kind,
      boxId,
      payload: JSON.stringify(payload),
      runAt: ctx.now(),
      createdAt: ctx.now(),
    })
    .onConflictDoNothing()
}

/** Off and on again: the box should still run, so the reconciler starts it once it is off. */
export async function restartBox(ctx: Ctx, box: BoxRow): Promise<BoxRow> {
  if (box.state !== "ready" || box.desiredState !== "running" || (await hasOpenJob(ctx, box.id)))
    throw new UserError("CONFLICT", "Only a running box can be restarted.")
  await enqueueJob(ctx, box.id, "stop", { target: "stopped" })
  await setBoxState(ctx, box, "ready", { error: RESTARTING })
  return (await loadBox(ctx, box.id)) ?? box
}

async function loadBox(ctx: Ctx, id: string) {
  return (await ctx.db.query.boxes.findFirst({ where: eq(boxes.id, id) })) ?? null
}

/** From here the server has its full time to boot, however long it took to get one. */
async function storeServer(ctx: Ctx, box: BoxRow, serverId: string) {
  await ctx.db
    .update(boxes)
    .set({ providerServerId: serverId, stateChangedAt: ctx.now(), error: null })
    .where(eq(boxes.id, box.id))
  await ctx.boxEvent(box.id, "provider", "server created")
}

async function runCreate(ctx: Ctx, box: BoxRow) {
  if (box.state !== "provisioning" || box.desiredState === "deleted" || box.providerServerId) return
  const provider = ctx.providerOf(box)
  // Adopt a server that an earlier, interrupted attempt created.
  const [existing] = (await provider.listByLabel(boxLabels(box.id))).filter(
    (s) => s.status !== "deleting",
  )
  if (existing) {
    await storeServer(ctx, box, existing.id)
    return
  }
  const key = await ctx.claimKey()
  if (!key) throw new PermanentError("claim signing key missing")
  const [user] = await ctx.db
    .select({ id: users.id, email: users.email, name: users.name })
    .from(customers)
    .innerJoin(users, eq(users.id, customers.userId))
    .where(eq(customers.id, box.customerId))
    .limit(1)
  if (!user) throw new PermanentError("box owner missing")

  const edge = await edgeFor(ctx, box.id)
  const claim = await signClaimToken(key, {
    issuer: ctx.cfg.appUrl,
    boxId: box.id,
    userId: user.id,
    email: user.email,
    // Older accounts without a name got the start of their email address instead.
    name: user.name === user.email.split("@")[0] ? undefined : user.name,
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
    name: box.name,
    appUrl: ctx.cfg.appUrl,
    claimToken: claim.token,
    claimPublicKey: key.publicKey,
    callbackToken,
    edgeEndpointId: edge.endpointId,
    edgePublicKey: edge.publicKey,
    planForAce: ctx.cfg.planForAce,
    template: boxTemplate(box),
  })
  const server = await provider.create({
    boxId: box.id,
    name: box.name,
    location: box.location as Location,
    size: box.size as BoxSize,
    userData,
  })
  await storeServer(ctx, box, server.id)
}

interface StopPayload {
  target?: BoxState
  /** When the system was asked to shut down. */
  askedAt?: number
}

/** Shuts the server down. Returns the payload to continue with while it is not off yet. */
async function runStop(ctx: Ctx, box: BoxRow, payload: StopPayload): Promise<StopPayload | null> {
  const provider = ctx.providerOf(box)
  const id = box.providerServerId
  const server = id ? await provider.get(id) : null
  if (id && server && server.status !== "off") {
    const { askedAt = ctx.now() } = payload
    if (!payload.askedAt)
      await provider.stop(id).catch(() => console.warn("shutdown request failed", box.id))
    else if (ctx.now() - askedAt >= POWER_OFF_AFTER_MS) await provider.powerOff(id)
    return { ...payload, askedAt }
  }
  await setBoxState(ctx, box, payload.target === "suspended" ? "suspended" : "stopped", {
    healthy: false,
  })
  return null
}

/** Returns a payload when the job has to look again shortly, null when it is done. */
async function runJob(ctx: Ctx, kind: JobKind, box: BoxRow, payload: StopPayload) {
  switch (kind) {
    case "create":
      await runCreate(ctx, box)
      return null
    case "start":
      if (!box.providerServerId) return null
      await ctx.providerOf(box).start(box.providerServerId)
      await setBoxState(ctx, box, "booting", { healthy: false })
      return null
    case "stop":
      return runStop(ctx, box, payload)
    case "destroy":
      if (box.providerServerId) await ctx.providerOf(box).destroy(box.providerServerId)
      await ctx.db
        .update(boxes)
        .set({ providerServerId: null, callbackTokenHash: null, error: null })
        .where(eq(boxes.id, box.id))
      if (box.desiredState === "deleted") await setBoxState(ctx, box, "deleted")
      return null
  }
}

/** Runs due jobs: lock, execute, retry with backoff. */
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
    const kind = job.kind as JobKind
    const finish = (set: Partial<typeof jobs.$inferInsert>) =>
      ctx.db
        .update(jobs)
        .set({ lockedUntil: null, ...set })
        .where(eq(jobs.id, job.id))
    try {
      const again = box && (await runJob(ctx, kind, box, JSON.parse(job.payload)))
      if (again) await finish({ payload: JSON.stringify(again), runAt: ctx.now() + STOP_POLL_MS })
      else await finish({ doneAt: ctx.now(), outcome: "done" })
    } catch (err) {
      // The customer paid: a full house is no failed attempt, we wait for a free server.
      const full = err instanceof NoCapacityError
      const attempts = job.attempts + (full ? 0 : 1)
      const lastError = (err instanceof Error ? err.message : String(err)).slice(0, 300)
      console.warn("job failed", kind, job.boxId, attempts, lastError)
      const giveUp = attempts >= MAX_CREATE_ATTEMPTS || err instanceof PermanentError
      if (kind === "create" && !full && giveUp) {
        await finish({ attempts, lastError, doneAt: ctx.now(), outcome: "failed" })
        if (box) await setBoxState(ctx, box, "failed", { error: FAILED_MESSAGES.create })
      } else {
        const backoff = Math.min(BACKOFF_BASE_MS * 2 ** (attempts - 1), BACKOFF_MAX_MS)
        const delay = full ? FULL_RETRY_MS : backoff
        await finish({ attempts, lastError, runAt: ctx.now() + delay })
        await ctx.db
          .update(boxes)
          .set({ error: TRYING_MESSAGES[full ? "full" : kind] })
          .where(eq(boxes.id, job.boxId))
      }
    }
  }
}

// ---- reconcile -----------------------------------------------------------------------------

/** The first build of a box that was never ready gets a second try on a new server by itself. */
async function rebuildOnce(ctx: Ctx, box: BoxRow) {
  if (box.readyAt) return false
  const before = await ctx.db.query.boxEvents.findFirst({
    where: and(eq(boxEvents.boxId, box.id), eq(boxEvents.kind, "rebuild")),
  })
  if (before) return false
  console.warn("first build failed, building again", box.id)
  if (await setBoxState(ctx, box, "requested", REBUILD))
    await ctx.boxEvent(box.id, "rebuild", "first build failed")
  return true
}

/** Plans every live box and applies the plan (state changes now, provider work as jobs). */
export async function reconcileBoxes(ctx: Ctx) {
  const rows = await ctx.db.select().from(boxes).where(ne(boxes.state, "deleted"))
  const now = ctx.now()
  for (const box of rows) {
    if (await hasOpenJob(ctx, box.id)) continue
    const sub = await subscriptionForBox(ctx, box.id)
    let server: { status: ServerStatus } | null | undefined
    if (box.providerServerId && LOOKUP_STATES.includes(box.state as BoxState)) {
      try {
        server = await ctx.providerOf(box).get(box.providerServerId)
      } catch {
        server = undefined
      }
    }
    const plan = planBox({ box, entitlement: entitlement(sub, now), server, now })
    if (plan.state === "failed" && (await rebuildOnce(ctx, box))) continue
    if (plan.state || plan.error)
      await setBoxState(
        ctx,
        box,
        plan.state ?? (box.state as BoxState),
        plan.error ? { error: plan.error } : {},
      )
    if (plan.job) await enqueueJob(ctx, box.id, plan.job.kind, { target: plan.job.target })
  }
}

/** Fake mode: play the box's part (callback converging, then ready and claimed, then every 5 minutes). */
export async function simulateCallbacks(ctx: Ctx) {
  const now = ctx.now()
  const rows = await ctx.db
    .select()
    .from(boxes)
    .where(
      and(
        or(
          and(
            inArray(boxes.state, ["booting", "converging"]),
            lte(boxes.stateChangedAt, now - FAKE_CALLBACK_DELAY_MS),
          ),
          and(eq(boxes.state, "ready"), lte(boxes.lastSeenAt, now - FAKE_REPORT_EVERY_MS)),
        ),
        ne(boxes.desiredState, "deleted"),
      ),
    )
  for (const box of rows.filter((row) => isSimulated(ctx, row))) {
    await applyCallback(ctx, box, {
      version: "0.0.0-fake",
      healthy: box.state !== "booting",
      onboarding_complete: box.onboardingComplete,
      endpoint_id: box.endpointId ?? "",
    })
  }
}

// ---- janitor -------------------------------------------------------------------------------

/** Every chore runs, even when one before it fails. */
export async function janitor(ctx: Ctx) {
  const chores = {
    deleteOrphanServers,
    enableBackups,
    settleCheckouts,
    resyncSubscriptions,
    sendTrialReminders,
    tellAboutSilentBoxes,
    releaseEndedBoxes,
    pruneOldRows,
  }
  for (const [name, chore] of Object.entries(chores))
    await chore(ctx).catch((err) => console.warn("janitor:", name, String(err).slice(0, 200)))
}

/** The servers of every backend. One that does not answer must not keep us from the others. */
async function forEachBackend(
  ctx: Ctx,
  fn: (id: BackendId, provider: BoxProvider, servers: Server[]) => Promise<void>,
) {
  for (const [id, provider] of ctx.backends()) {
    try {
      await fn(id, provider, await provider.listByLabel({ [ROLE_LABEL]: "box" }))
    } catch (err) {
      console.warn("janitor: backend", id, String(err).slice(0, 200))
    }
  }
}

/** Provider servers with our label but no matching registry row are deleted. */
const deleteOrphanServers = (ctx: Ctx) =>
  forEachBackend(ctx, async (backend, provider, servers) => {
    for (const server of servers) {
      const boxId = server.labels[BOX_LABEL]
      const box = boxId ? await loadBox(ctx, boxId) : null
      const orphan =
        !box ||
        box.state === "deleted" ||
        // An order can move to another backend while its old server still exists.
        ctx.backendOf(box) !== backend ||
        (box.providerServerId !== server.id && !["requested", "provisioning"].includes(box.state))
      if (orphan && server.status !== "deleting") {
        await provider.destroy(server.id).catch(() => console.warn("janitor: destroy failed"))
        await ctx.audit("janitor.orphan_server_deleted", null, server.id)
      }
    }
  })

/** Every box is backed up daily. A look at the servers also catches those where it failed before. */
const enableBackups = (ctx: Ctx) =>
  forEachBackend(ctx, async (_, provider, servers) => {
    if (!provider.hasBackups) return
    for (const server of servers.filter((s) => s.status === "running" && !s.backups))
      await provider
        .enableBackups(server.id)
        .catch((err) => console.warn("janitor: backups failed", String(err).slice(0, 200)))
  })

/** Mails the owner once when a box stopped answering. */
async function tellAboutSilentBoxes(ctx: Ctx) {
  const now = ctx.now()
  // When we were away, nobody could report.
  if (now - Number((await readSystem(ctx, "last_cron_at")) ?? 0) > OUTAGE_MS) return
  const running = await ctx.db.select().from(boxes).where(eq(boxes.state, "ready"))
  for (const box of running.filter((b) => isSilent(b, now))) {
    const told = await ctx.db.query.boxEvents.findFirst({
      where: and(
        eq(boxEvents.boxId, box.id),
        eq(boxEvents.kind, "silent"),
        gt(boxEvents.at, box.lastSeenAt ?? 0),
      ),
    })
    if (told) continue
    const sent = await sendMail(ctx, box.customerId, `silent-${box.id}-${box.lastSeenAt}`, {
      subject: `Your box ${box.name} does not answer`,
      text: [
        "Your box has not answered for a while, so Ace cannot work there right now. Your files are safe.",
        "A restart usually helps.",
      ],
      button: { label: "See your box", url: `${ctx.cfg.appUrl}/boxes` },
    })
    // Without the event the next run tries again.
    if (sent || !ctx.cfg.mail) await ctx.boxEvent(box.id, "silent", "no report")
  }
}

/** Deletes boxes 30 days after their subscription ended, and boxes nobody paid for in 7 days. */
async function releaseEndedBoxes(ctx: Ctx) {
  const now = ctx.now()
  const rows = await ctx.db
    .select()
    .from(boxes)
    .where(
      and(
        ne(boxes.desiredState, "deleted"),
        inArray(boxes.state, ["requested", "suspended", "stopped", "failed"]),
      ),
    )
  const isOver = (box: BoxRow, sub: SubscriptionRow | null) =>
    box.state === "requested"
      ? entitlement(sub, now) !== "run" && box.updatedAt < now - UNPAID_RETENTION_MS
      : sub !== null &&
        ["canceled", "unpaid"].includes(sub.status) &&
        sub.statusChangedAt < now - CANCELED_RETENTION_MS
  for (const box of rows) {
    const sub = await subscriptionForBox(ctx, box.id)
    if (!isOver(box, sub)) continue
    try {
      // The disk goes for good, so ask Stripe first: a payment may have arrived without a webhook.
      await closeCheckout(ctx, box)
      if (sub && ctx.cfg.stripe) await syncSubscription(ctx, sub.id)
      if (isOver(box, await subscriptionForBox(ctx, box.id))) await releaseBox(ctx, box)
    } catch (err) {
      console.warn("release failed", box.id, String(err).slice(0, 200))
    }
  }
}

/** Expired auth material and old jobs. */
async function pruneOldRows(ctx: Ctx) {
  const now = ctx.now()
  await ctx.db.delete(oidcFlows).where(lt(oidcFlows.expiresAt, now - 60 * 60_000))
  await ctx.db.delete(browserSignIns).where(lt(browserSignIns.expiresAt, now))
  await ctx.db.delete(googleRequests).where(lt(googleRequests.expiresAt, now))
  await ctx.db.delete(sessions).where(lt(sessions.expiresAt, now))
  await ctx.db
    .delete(jobs)
    .where(and(isNotNull(jobs.doneAt), lt(jobs.doneAt, now - 7 * 24 * 60 * 60_000)))
  await pruneRateLimits(ctx)
}

// ---- the tick ------------------------------------------------------------------------------

const LOCK_KEY = "reconcile_lock"
/** A reconciler pass holds the lock at most this long; a crashed holder is replaced after it. */
export const RECONCILE_LOCK_MS = JOB_LOCK_MS

/**
 * Runs `fn` while holding the reconciler lease (D1 has no row locks: one conditional upsert takes
 * it). Returns null without running when another pass (cron, webhook, dev loop) holds it.
 */
export async function withReconcileLock<T>(ctx: Ctx, fn: () => Promise<T>): Promise<T | null> {
  const owner = newId("lck")
  const now = ctx.now()
  const [won] = await ctx.db
    .insert(systemState)
    .values({ key: LOCK_KEY, value: owner, updatedAt: now })
    .onConflictDoUpdate({
      target: systemState.key,
      set: { value: owner, updatedAt: now },
      setWhere: lt(systemState.updatedAt, now - RECONCILE_LOCK_MS),
    })
    .returning({ value: systemState.value })
  if (won?.value !== owner) return null
  try {
    return await fn()
  } finally {
    await ctx.db
      .delete(systemState)
      .where(and(eq(systemState.key, LOCK_KEY), eq(systemState.value, owner)))
  }
}

/** One reconciler pass. Returns whether boxes are still moving (worth another tick soon). */
export async function tick(ctx: Ctx): Promise<{ busy: boolean }> {
  const now = ctx.now()
  const ran = await withReconcileLock(ctx, async () => {
    await reconcileBoxes(ctx)
    await runJobs(ctx)
    await simulateCallbacks(ctx)
    const lastJanitor = Number((await readSystem(ctx, "last_janitor_at")) ?? 0)
    if (now - lastJanitor >= JANITOR_EVERY_MS) {
      await writeSystem(ctx, "last_janitor_at", String(now))
      await janitor(ctx)
    }
    // Last, so the health check shows when passes stop succeeding.
    await writeSystem(ctx, "last_cron_at", String(now))
    return true
  })
  // Another pass is running: report busy so the cron loop tries again shortly.
  if (!ran) return { busy: true }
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

/** Reconcile and run jobs right away (after a webhook), unless a pass is already running. */
export const reconcileNow = (ctx: Ctx) =>
  withReconcileLock(ctx, async () => {
    await reconcileBoxes(ctx)
    await runJobs(ctx)
  })
