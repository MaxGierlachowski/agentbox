import {
  type Box,
  type BoxProgress,
  type BoxSize,
  type BoxState,
  type Location,
  MAX_BOXES,
  MAX_TRIAL_BOXES,
  type Me,
  SIZES,
} from "@workspace/cloud-contract"
import { boxEvents, boxes, jobs, subscriptions } from "@workspace/cloud-db"
import { and, asc, desc, eq, isNull, ne } from "drizzle-orm"
import type { CustomerRow } from "../auth/session"
import type { Ctx } from "../ctx"
import { openLink } from "../edge"
import { newId } from "../lib/crypto"
import { type BoxRow, entitlement, progressSteps, type SubscriptionRow } from "./state"

/** A user-facing error: the message is safe to show. */
export class UserError extends Error {
  constructor(
    readonly code: "BAD_REQUEST" | "NOT_FOUND" | "CONFLICT" | "PRECONDITION_FAILED" | "FORBIDDEN",
    message: string,
  ) {
    super(message)
  }
}

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString())

export function toApiBox(ctx: Ctx, row: BoxRow): Box {
  return {
    id: row.id,
    name: row.name,
    host: `${row.name}.${ctx.cfg.boxDomain}`,
    location: row.location as Location,
    size: row.size as BoxSize,
    state: row.state as BoxState,
    desiredState: row.desiredState as Box["desiredState"],
    version: row.version,
    createdAt: new Date(row.createdAt).toISOString(),
    readyAt: iso(row.readyAt),
    lastSeenAt: iso(row.lastSeenAt),
    setup: {
      claimed: row.setupClaimed,
      aiConnected: row.aiConnected,
      onboardingComplete: row.onboardingComplete,
    },
    error: row.state === "failed" ? row.error : null,
    openable:
      ctx.cfg.edgePublicKey !== null &&
      row.state === "ready" &&
      row.edgeTrusted &&
      row.endpointId !== null,
  }
}

/** Whether a box that can be opened lives at `<name>.<boxDomain>`. */
export async function isBoxHost(ctx: Ctx, host: string) {
  const suffix = `.${ctx.cfg.boxDomain}`
  if (!host.endsWith(suffix)) return false
  const box = await ctx.db.query.boxes.findFirst({
    where: and(
      eq(boxes.name, host.slice(0, -suffix.length)),
      eq(boxes.edgeTrusted, true),
      isNull(boxes.deletedAt),
    ),
  })
  return Boolean(box)
}

/** Live (not deleted) boxes of a customer, oldest first. */
export function listBoxes(ctx: Ctx, customerId: string) {
  return ctx.db
    .select()
    .from(boxes)
    .where(and(eq(boxes.customerId, customerId), isNull(boxes.deletedAt)))
    .orderBy(asc(boxes.createdAt))
}

/** The only way to load a box for a user: always filtered by the session's customer. */
export async function ownedBox(ctx: Ctx, customerId: string, boxId: string): Promise<BoxRow> {
  const [row] = await ctx.db
    .select()
    .from(boxes)
    .where(and(eq(boxes.id, boxId), eq(boxes.customerId, customerId), isNull(boxes.deletedAt)))
    .limit(1)
  if (!row) throw new UserError("NOT_FOUND", "Box not found")
  return row
}

const LIVE_STATUSES = ["trialing", "active", "past_due"]

/** The subscription that governs a box: a live one (trialing, active, past_due) first, else the latest. */
export async function subscriptionForBox(ctx: Ctx, boxId: string) {
  const rows = await ctx.db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.boxId, boxId))
    .orderBy(desc(subscriptions.updatedAt))
  return rows.find((s) => LIVE_STATUSES.includes(s.status)) ?? rows[0] ?? null
}

const RESERVED = new Set([
  "admin",
  "agentbox",
  "api",
  "app",
  "billing",
  "box",
  "cdn",
  "docs",
  "edge",
  "help",
  "mail",
  "root",
  "status",
  "support",
  "test",
  "www",
])
const SLUG = /^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/

export async function checkName(ctx: Ctx, name: string, exceptBoxId?: string) {
  if (!SLUG.test(name))
    return {
      available: false,
      reason: "Use 3 to 32 characters: a to z, 0 to 9 and dashes, not at the start or end.",
      suggestion: null,
    }
  const taken = async (n: string) => {
    if (RESERVED.has(n)) return true
    const [row] = await ctx.db
      .select({ id: boxes.id })
      .from(boxes)
      .where(and(eq(boxes.name, n), isNull(boxes.deletedAt)))
      .limit(1)
    return Boolean(row && row.id !== exceptBoxId)
  }
  if (!(await taken(name))) return { available: true, reason: null, suggestion: null }
  const base = name.slice(0, 28).replace(/-+$/, "")
  for (let i = 2; i < 10; i++) {
    const candidate = `${base}-${i}`
    if (!(await taken(candidate)))
      return { available: false, reason: "This name is taken.", suggestion: candidate }
  }
  return { available: false, reason: "This name is taken.", suggestion: null }
}

/**
 * Creates a box in state requested. A customer has at most one unpaid requested box: creating
 * again (for example after leaving the checkout) updates that box instead.
 */
async function inTrial(ctx: Ctx, live: BoxRow[]): Promise<boolean> {
  for (const box of live) {
    if ((await subscriptionForBox(ctx, box.id))?.status === "trialing") return true
  }
  return false
}

export async function createBox(
  ctx: Ctx,
  customer: CustomerRow,
  input: { name: string; location: Location; size: BoxSize },
): Promise<BoxRow> {
  if (!SIZES[input.size].available)
    throw new UserError("BAD_REQUEST", "This box size is not available yet.")
  const live = await listBoxes(ctx, customer.id)
  let unpaid: BoxRow | undefined
  for (const box of live) {
    if (box.state === "requested" && !(await subscriptionForBox(ctx, box.id))) unpaid = box
  }
  const name = await checkName(ctx, input.name, unpaid?.id)
  if (!name.available) throw new UserError("CONFLICT", name.reason ?? "This name is taken.")
  const now = ctx.now()
  if (unpaid) {
    const [row] = await ctx.db
      .update(boxes)
      .set({ name: input.name, location: input.location, size: input.size, updatedAt: now })
      .where(eq(boxes.id, unpaid.id))
      .returning()
    return row as BoxRow
  }
  if (live.length >= MAX_BOXES)
    throw new UserError("PRECONDITION_FAILED", `You can have up to ${MAX_BOXES} boxes.`)
  if (live.length >= MAX_TRIAL_BOXES && (await inTrial(ctx, live)))
    throw new UserError("PRECONDITION_FAILED", "More boxes are available after the trial.")
  const [row] = await ctx.db
    .insert(boxes)
    .values({
      id: newId("box"),
      customerId: customer.id,
      name: input.name,
      location: input.location,
      size: input.size,
      state: "requested",
      desiredState: "running",
      createdAt: now,
      updatedAt: now,
      stateChangedAt: now,
    })
    .returning()
  const box = row as BoxRow
  await ctx.boxEvent(box.id, "state", "requested")
  return box
}

/** Updates the state and records the transition in box_events. */
export async function setBoxState(
  ctx: Ctx,
  box: Pick<BoxRow, "id" | "state">,
  state: BoxState,
  patch: Partial<BoxRow> = {},
) {
  const now = ctx.now()
  const changed = box.state !== state
  await ctx.db
    .update(boxes)
    .set({
      ...patch,
      state,
      updatedAt: now,
      ...(changed ? { stateChangedAt: now } : {}),
      ...(state === "ready" && changed ? { readyAt: now } : {}),
      ...(state === "deleted" ? { deletedAt: now } : {}),
    })
    .where(eq(boxes.id, box.id))
  if (changed) await ctx.boxEvent(box.id, "state", state)
}

export async function setDesired(ctx: Ctx, box: BoxRow, desiredState: BoxRow["desiredState"]) {
  if (box.state === "destroying" || box.state === "deleted")
    throw new UserError("CONFLICT", "This box is being deleted.")
  await ctx.db.update(boxes).set({ desiredState, updatedAt: ctx.now() }).where(eq(boxes.id, box.id))
  return { ...box, desiredState }
}

export async function retryBox(ctx: Ctx, box: BoxRow) {
  if (box.state !== "failed") throw new UserError("CONFLICT", "Only a failed box can be retried.")
  // Cancel leftover jobs; the reconciler removes an old server first, then builds a new one.
  await ctx.db
    .update(jobs)
    .set({ doneAt: ctx.now(), outcome: "canceled" })
    .where(and(eq(jobs.boxId, box.id), isNull(jobs.doneAt)))
  await setBoxState(ctx, box, "requested", { error: null, desiredState: "running", healthy: false })
  return { ...box, state: "requested", error: null, desiredState: "running" }
}

export async function deleteBox(ctx: Ctx, box: BoxRow, confirmName: string) {
  if (confirmName !== box.name) throw new UserError("BAD_REQUEST", "Type the box name to confirm.")
  await ctx.db
    .update(boxes)
    .set({ desiredState: "deleted", updatedAt: ctx.now() })
    .where(eq(boxes.id, box.id))
  await ctx.boxEvent(box.id, "delete", "deletion requested")
}

export async function boxProgress(ctx: Ctx, box: BoxRow): Promise<BoxProgress> {
  const events = await ctx.db
    .select()
    .from(boxEvents)
    .where(and(eq(boxEvents.boxId, box.id), eq(boxEvents.kind, "state")))
    .orderBy(asc(boxEvents.at), asc(boxEvents.id))
  const reached: Partial<Record<BoxState, number>> = {}
  let lastActive: BoxState | null = null
  for (const e of events) {
    const s = e.message as BoxState
    reached[s] = e.at
    if (s !== "failed") lastActive = s
  }
  const { steps, etaSeconds } = progressSteps(box, reached, lastActive)
  return { box: toApiBox(ctx, box), steps, etaSeconds }
}

export async function openUrl(ctx: Ctx, box: BoxRow, userId: string) {
  const { openable, host } = toApiBox(ctx, box)
  const key = await ctx.claimKey()
  if (!openable || !box.endpointId || !key)
    throw new UserError(
      "PRECONDITION_FAILED",
      "Opening boxes from the panel is not available yet. We will email you when it is.",
    )
  const path = box.onboardingComplete ? "/hermes/" : "/onboarding"
  const { id: boxId, endpointId } = box
  return { url: await openLink(ctx, key, host, { sub: userId, boxId, endpointId, path }) }
}

const BUILDING: BoxState[] = ["provisioning", "booting", "converging"]

/** Where the panel sends a signed-in user (frame flow). */
export async function nextStep(ctx: Ctx, customerId: string): Promise<Pick<Me, "next" | "boxId">> {
  const live = (await listBoxes(ctx, customerId)).filter((b) => b.desiredState !== "deleted")
  if (live.length === 0) return { next: "new-box", boxId: null }
  for (const box of live) {
    if (box.state !== "requested") continue
    const sub = await subscriptionForBox(ctx, box.id)
    if (entitlement(sub, ctx.now()) !== "run") return { next: "checkout", boxId: box.id }
    return { next: "provisioning", boxId: box.id }
  }
  const building = live.find((b) => BUILDING.includes(b.state as BoxState))
  if (building) return { next: "provisioning", boxId: building.id }
  return { next: "boxes", boxId: null }
}

/** Live subscriptions of a customer first (trialing, active, past_due), else the latest. */
export async function primarySubscription(
  ctx: Ctx,
  customerId: string,
): Promise<SubscriptionRow | null> {
  const rows = await ctx.db
    .select()
    .from(subscriptions)
    .where(
      and(eq(subscriptions.customerId, customerId), ne(subscriptions.status, "incomplete_expired")),
    )
    .orderBy(desc(subscriptions.updatedAt))
  const live = rows.find((s) => LIVE_STATUSES.includes(s.status))
  return live ?? rows[0] ?? null
}
