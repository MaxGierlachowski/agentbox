import {
  type Autonomy,
  type Backend,
  type BackendId,
  type Box,
  type BoxPage,
  type BoxProgress,
  type BoxSize,
  type BoxState,
  type BoxSubscription,
  type Location,
  MAX_BOXES,
  MAX_TRIAL_BOXES,
  type Me,
  SIZES,
  type SubscriptionStatus,
  type TeamRole,
  type Template,
} from "@workspace/cloud-contract"
import { backendAccess, boxEvents, boxes, jobs, subscriptions } from "@workspace/cloud-db"
import { and, asc, desc, eq, inArray, isNull, lt, ne, or, sql } from "drizzle-orm"
import type { CustomerRow, SessionInfo } from "../auth/session"
import type { Ctx } from "../ctx"
import { openLink } from "../edge"
import { newId, sha256Hex, timingSafeEqual } from "../lib/crypto"
import { sendMail } from "../lib/mail"
import { updateFor } from "./release"
import {
  type BoxRow,
  CANCELED_RETENTION_MS,
  entitlement,
  installLabel,
  isSilent,
  type JobKind,
  PAST_DUE_GRACE_MS,
  progressSteps,
  type SubscriptionRow,
} from "./state"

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

function toApiSubscription(box: BoxRow, sub: SubscriptionRow | null): BoxSubscription {
  const status = (sub?.status ?? "none") as SubscriptionStatus
  // A box that was never built has nothing to delete.
  const ended = ["canceled", "unpaid"].includes(status) && box.state !== "requested"
  return {
    status,
    trialEndsAt: iso(sub?.trialEnd ?? null),
    currentPeriodEnd: iso(sub?.currentPeriodEnd ?? null),
    cancelAtPeriodEnd: sub?.cancelAtPeriodEnd ?? false,
    powerOffAt: sub && status === "past_due" ? iso(sub.statusChangedAt + PAST_DUE_GRACE_MS) : null,
    deletesAt: sub && ended ? iso(sub.statusChangedAt + CANCELED_RETENTION_MS) : null,
    nextChargeCents: sub?.nextChargeCents ?? null,
  }
}

/** The copy of the template a box was ordered with. */
export const boxTemplate = (row: BoxRow): Template | null =>
  row.template === null ? null : JSON.parse(row.template)

export async function toApiBox(ctx: Ctx, row: BoxRow): Promise<Box> {
  const template = boxTemplate(row)
  const hasBackups = ctx.backends().get(ctx.backendOf(row))?.hasBackups ?? false
  return {
    id: row.id,
    name: row.name,
    host: `${row.name}.${ctx.cfg.boxDomain}`,
    backend: ctx.backendOf(row),
    location: row.location as Location,
    size: row.size as BoxSize,
    state: row.state as BoxState,
    desiredState: row.desiredState as Box["desiredState"],
    version: row.version,
    update: await updateFor(ctx, row.version),
    createdAt: new Date(row.createdAt).toISOString(),
    readyAt: iso(row.readyAt),
    upSince: row.state === "ready" ? iso(row.stateChangedAt) : null,
    lastSeenAt: iso(row.lastSeenAt),
    silent: isSilent(row, ctx.now()),
    setup: {
      claimed: row.setupClaimed,
      aiConnected: row.aiConnected,
      onboardingComplete: row.onboardingComplete,
    },
    error: row.error,
    openable: isOpenable(ctx, row),
    membersInBox: row.membersInBox,
    backups: hasBackups && row.readyAt !== null && row.providerServerId !== null,
    subscription: toApiSubscription(row, await subscriptionForBox(ctx, row.id)),
    template: template && { id: template.id, name: template.name },
    access: boxAccess(row),
  }
}

/** Whether the edge gets people into the box right now. */
export const isOpenable = (ctx: Ctx, row: BoxRow): row is BoxRow & { endpointId: string } =>
  ctx.cfg.edgePublicKey !== null &&
  row.state === "ready" &&
  row.desiredState === "running" &&
  row.edgeTrusted &&
  row.endpointId !== null

const boxAccess = ({ access }: Pick<BoxRow, "access">): string[] | null =>
  access === null ? null : JSON.parse(access)

/** Admins use every box of the team, a member may be left out of one. */
export function mayUse(box: Pick<BoxRow, "access">, role: TeamRole, userId: string) {
  return role !== "member" || (boxAccess(box)?.includes(userId) ?? true)
}

/** The box that calls with the token from its cloud-init, or null. */
export async function boxByToken(ctx: Ctx, id: string, authorization: string | undefined) {
  const token = authorization?.match(/^Bearer (.+)$/)?.[1]?.trim()
  const box = await ctx.db.query.boxes.findFirst({ where: eq(boxes.id, id) })
  const ok =
    token &&
    box?.callbackTokenHash &&
    !["destroying", "deleted"].includes(box.state) &&
    timingSafeEqual(await sha256Hex(token), box.callbackTokenHash)
  return ok ? box : null
}

/** The box that trusts our edge and lives at `<name>.<boxDomain>`. */
export async function boxAtHost(ctx: Ctx, host: string) {
  const suffix = `.${ctx.cfg.boxDomain}`
  if (!host.endsWith(suffix)) return undefined
  return ctx.db.query.boxes.findFirst({
    where: and(
      eq(boxes.name, host.slice(0, -suffix.length)),
      eq(boxes.edgeTrusted, true),
      isNull(boxes.deletedAt),
    ),
  })
}

/** Live (not deleted) boxes of a customer, oldest first. */
export function listBoxes(ctx: Ctx, customerId: string) {
  return ctx.db
    .select()
    .from(boxes)
    .where(and(eq(boxes.customerId, customerId), isNull(boxes.deletedAt)))
    .orderBy(asc(boxes.createdAt))
}

/** A box of the customer. For a request use `sessionBox`, which knows who asks. */
export async function ownedBox(ctx: Ctx, customerId: string, boxId: string): Promise<BoxRow> {
  const [row] = await ctx.db
    .select()
    .from(boxes)
    .where(and(eq(boxes.id, boxId), eq(boxes.customerId, customerId), isNull(boxes.deletedAt)))
    .limit(1)
  if (!row) throw new UserError("NOT_FOUND", "Box not found")
  return row
}

/** The only way to load a box for a user: in the team they work in, and open to them. */
export async function sessionBox(ctx: Ctx, { customer, role, user }: SessionInfo, boxId: string) {
  const box = await ownedBox(ctx, customer.id, boxId)
  if (!mayUse(box, role, user.id)) throw new UserError("NOT_FOUND", "Box not found")
  return box
}

export const LIVE_STATUSES = ["trialing", "active", "past_due"]

/** The subscription that governs a box: a live one (trialing, active, past_due) first, else the latest. */
export async function subscriptionForBox(ctx: Ctx, boxId: string) {
  const rows = await ctx.db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.boxId, boxId))
    .orderBy(desc(subscriptions.updatedAt))
  return rows.find((s) => LIVE_STATUSES.includes(s.status)) ?? rows[0] ?? null
}

const NAME_TAKEN = "This name is taken."
const RESERVED = new Set([
  "account",
  "admin",
  "agentbox",
  "api",
  "app",
  "auth",
  "billing",
  "box",
  "cdn",
  "docs",
  "edge",
  "help",
  "login",
  "mail",
  "root",
  "status",
  "support",
  "test",
  "www",
])
const SLUG = /^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/

/** `ownUnpaidId` is the customer's unpaid box: creating again renames it, so its name is free to them. */
export async function checkName(
  ctx: Ctx,
  customerId: string,
  name: string,
  ownUnpaidId?: string,
): Promise<{ available: boolean; reason: string | null; suggestion: string | null }> {
  if (!SLUG.test(name))
    return {
      available: false,
      reason: "Use 3 to 32 characters: a to z, 0 to 9 and dashes, not at the start or end.",
      suggestion: null,
    }
  const blocked = async (n: string) => {
    // xn-- would be shown as an international domain name.
    if (RESERVED.has(n) || n.startsWith("xn--")) return "This name is reserved."
    const row = await ctx.db.query.boxes.findFirst({
      where: and(eq(boxes.name, n), isNull(boxes.deletedAt)),
    })
    if (!row || row.id === ownUnpaidId) return null
    return row.customerId === customerId && row.desiredState === "deleted"
      ? "Your old box is still being removed."
      : NAME_TAKEN
  }
  const reason = await blocked(name)
  if (!reason) return { available: true, reason, suggestion: null }
  const base = name.slice(0, 28).replace(/-+$/, "")
  for (let i = 2; i < 10; i++) {
    const candidate = `${base}-${i}`
    if (!(await blocked(candidate))) return { available: false, reason, suggestion: candidate }
  }
  return { available: false, reason, suggestion: null }
}

const boxesNotDeleting = (customerId: string) =>
  and(eq(boxes.customerId, customerId), isNull(boxes.deletedAt), ne(boxes.desiredState, "deleted"))

/** The box a customer named but has not paid for yet. */
export async function unpaidBox(ctx: Ctx, customerId: string) {
  const requested = await ctx.db
    .select()
    .from(boxes)
    .where(and(boxesNotDeleting(customerId), eq(boxes.state, "requested")))
  for (const box of requested) {
    if (entitlement(await subscriptionForBox(ctx, box.id), ctx.now()) !== "run") return box
  }
  return undefined
}

/** One trial per customer: until it was used, and never again for a refused card. */
export async function trialAvailable(ctx: Ctx, customer: CustomerRow) {
  if (customer.trialUsed || customer.abuseFlag) return false
  const [earlier] = await ctx.db
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(and(eq(subscriptions.customerId, customer.id), ne(subscriptions.status, "incomplete")))
    .limit(1)
  return !earlier
}

async function boxLimit(ctx: Ctx, customer: CustomerRow) {
  const [trial] = await ctx.db
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(and(eq(subscriptions.customerId, customer.id), eq(subscriptions.status, "trialing")))
    .limit(1)
  return trial || (await trialAvailable(ctx, customer)) ? MAX_TRIAL_BOXES : MAX_BOXES
}

/** Two requests can pass the name check together; the unique index lets one of them win. */
async function orNameTaken<T>(write: Promise<T>): Promise<T> {
  try {
    return await write
  } catch (err) {
    const { message, cause } = err as Error
    if (`${message} ${cause}`.includes("UNIQUE constraint failed: boxes.name"))
      throw new UserError("CONFLICT", NAME_TAKEN)
    throw err
  }
}

/** Where a user may order boxes: the default backend, and what `backend_access` gives them. */
export async function allowedBackends(ctx: Ctx, userId: string): Promise<Backend[]> {
  const rows = await ctx.db.select().from(backendAccess).where(eq(backendAccess.userId, userId))
  const allowed = [ctx.cfg.backends[0], ...rows.map((row) => row.backend)]
  return [...ctx.backends()]
    .filter(([id]) => allowed.includes(id))
    .map(([id, { locations }]) => ({ id, locations }))
}

/**
 * Creates a box in state requested. A customer has at most one unpaid requested box: creating
 * again (for example after leaving the checkout) updates that box instead.
 */
export async function createBox(
  ctx: Ctx,
  customer: CustomerRow,
  userId: string,
  input: {
    name: string
    backend?: BackendId
    location: Location
    size: BoxSize
    template: Template | null
  },
): Promise<BoxRow> {
  if (!SIZES[input.size].available)
    throw new UserError("BAD_REQUEST", "This box size is not available yet.")
  const { name, location, size, backend = ctx.cfg.backends[0] } = input
  const place = (await allowedBackends(ctx, userId)).find((b) => b.id === backend)
  if (!place?.locations.includes(location))
    throw new UserError("BAD_REQUEST", "This location is not available. Choose another one.")
  const template = input.template && JSON.stringify(input.template)
  const unpaid = await unpaidBox(ctx, customer.id)
  const { reason } = await checkName(ctx, customer.id, name, unpaid?.id)
  if (reason) throw new UserError("CONFLICT", reason)
  const now = ctx.now()
  if (unpaid) {
    // An old server stays behind on the other backend, where the janitor removes it.
    const moved = ctx.backendOf(unpaid) !== backend ? { providerServerId: null } : {}
    const [row] = await orNameTaken(
      ctx.db
        .update(boxes)
        .set({ name, backend, location, size, template, updatedAt: now, ...moved })
        .where(eq(boxes.id, unpaid.id))
        .returning(),
    )
    return row as BoxRow
  }
  const [row] = await orNameTaken(
    ctx.db
      .insert(boxes)
      .values({
        id: newId("box"),
        customerId: customer.id,
        name,
        backend,
        location,
        size,
        template,
        // Only for the admins until they share it with the team.
        access: "[]",
        state: "requested",
        desiredState: "running",
        createdAt: now,
        updatedAt: now,
        stateChangedAt: now,
      })
      .returning(),
  )
  const box = row as BoxRow
  // Insert first, then check the rank: parallel requests cannot all see room for one more.
  const limit = await boxLimit(ctx, customer)
  const allowed = await ctx.db
    .select({ id: boxes.id })
    .from(boxes)
    .where(boxesNotDeleting(customer.id))
    .orderBy(sql`rowid`)
    .limit(limit)
  if (!allowed.some((b) => b.id === box.id)) {
    await ctx.db.delete(boxes).where(eq(boxes.id, box.id))
    throw new UserError(
      "PRECONDITION_FAILED",
      limit === MAX_BOXES
        ? `You can have up to ${MAX_BOXES} boxes.`
        : "More boxes are available after the trial.",
    )
  }
  await ctx.boxEvent(box.id, "state", "requested")
  return box
}

/**
 * Updates the state and records the transition in box_events. An error belongs to the state it
 * happened in, so a transition clears it. `readyAt` is the first time this server was ready.
 * Changes nothing and returns false when the box left the state in `box` meanwhile: the reconciler
 * and the box itself report at the same time, and the slower one must not undo the other.
 */
export async function setBoxState(
  ctx: Ctx,
  box: Pick<BoxRow, "id" | "name" | "customerId" | "state" | "readyAt">,
  state: BoxState,
  patch: Partial<BoxRow> = {},
): Promise<boolean> {
  const now = ctx.now()
  const changed = box.state !== state
  const firstReady = state === "ready" && !box.readyAt
  const [updated] = await ctx.db
    .update(boxes)
    .set({
      ...(changed ? { stateChangedAt: now, error: null } : {}),
      ...(firstReady ? { readyAt: now } : {}),
      ...(state === "deleted" ? { deletedAt: now } : {}),
      ...patch,
      state,
      updatedAt: now,
    })
    .where(and(eq(boxes.id, box.id), eq(boxes.state, box.state)))
    .returning({ id: boxes.id })
  if (!updated) return false
  if (!changed) return true
  await ctx.boxEvent(box.id, "state", state)
  if (firstReady)
    await sendMail(ctx, box.customerId, `ready-${box.id}-${now}`, {
      subject: `Your box ${box.name} is ready`,
      text: ["Your box is up and running."],
      button: { label: "Open your box", url: `${ctx.cfg.appUrl}/boxes` },
    })
  if (state === "failed")
    await sendMail(ctx, box.customerId, `failed-${box.id}-${now}`, {
      subject: `Your box ${box.name} needs your attention`,
      text: [patch.error ?? "Something went wrong with your box."],
      button: { label: "See your box", url: `${ctx.cfg.appUrl}/boxes` },
    })
  return true
}

/** Drops the queued job of a box, unless it is running right now. The reconciler plans anew. */
export async function cancelOpenJob(
  ctx: Ctx,
  boxId: string,
  kinds: JobKind[] = ["create", "start", "stop", "destroy"],
) {
  await ctx.db
    .update(jobs)
    .set({ doneAt: ctx.now(), outcome: "canceled" })
    .where(
      and(
        eq(jobs.boxId, boxId),
        inArray(jobs.kind, kinds),
        isNull(jobs.doneAt),
        or(isNull(jobs.lockedUntil), lt(jobs.lockedUntil, ctx.now())),
      ),
    )
}

export async function setDesired(ctx: Ctx, box: BoxRow, desiredState: "running" | "stopped") {
  const [row] = await ctx.db
    .update(boxes)
    .set({ desiredState, error: box.state === "failed" ? box.error : null, updatedAt: ctx.now() })
    .where(and(eq(boxes.id, box.id), ne(boxes.desiredState, "deleted")))
    .returning()
  if (!row) throw new UserError("CONFLICT", "This box is being deleted.")
  if (box.desiredState !== desiredState) await cancelOpenJob(ctx, box.id, ["start", "stop"])
  return row
}

/** Starts a build from scratch: nothing the old server reported counts for the new one. */
export const REBUILD = {
  error: null,
  healthy: false,
  readyAt: null,
  callbackTokenHash: null,
  version: null,
  endpointId: null,
  edgeTrusted: false,
  setupClaimed: false,
  aiConnected: false,
  setupInApp: false,
  membersInBox: false,
  onboardingComplete: false,
} satisfies Partial<BoxRow>

/** Builds a failed box again: the reconciler removes the old server first. */
export async function retryBox(ctx: Ctx, box: BoxRow, confirmName?: string): Promise<BoxRow> {
  if (box.state !== "failed" || box.desiredState === "deleted")
    throw new UserError("CONFLICT", "Only a failed box can be retried.")
  if (box.readyAt && confirmName !== box.name)
    throw new UserError(
      "BAD_REQUEST",
      "This builds an empty box and deletes everything on the old one. Type the box name to confirm.",
    )
  await cancelOpenJob(ctx, box.id)
  const patch = { ...REBUILD, desiredState: "running" }
  if (!(await setBoxState(ctx, box, "requested", patch)))
    throw new UserError("CONFLICT", "Only a failed box can be retried.")
  return { ...box, ...patch, state: "requested" }
}

const RESTORABLE: BoxState[] = ["booting", "converging", "ready", "stopped"]

export async function listBackups(ctx: Ctx, box: BoxRow) {
  const { backups } = await toApiBox(ctx, box)
  if (!backups || !box.providerServerId) return []
  return ctx.providerOf(box).listBackups(box.providerServerId)
}

/** Brings back an earlier day: the box keeps its address, its owner and its server. */
export async function restoreBox(
  ctx: Ctx,
  box: BoxRow,
  input: { backupId: string; confirmName: string },
): Promise<BoxRow> {
  if (input.confirmName !== box.name)
    throw new UserError("BAD_REQUEST", "Type the box name to confirm.")
  const paid = entitlement(await subscriptionForBox(ctx, box.id), ctx.now()) === "run"
  if (!paid || box.desiredState === "deleted" || !RESTORABLE.includes(box.state as BoxState))
    throw new UserError("CONFLICT", "This box cannot be restored right now.")
  // Only backups of this very server: the id comes from the browser.
  const backup = (await listBackups(ctx, box)).find((b) => b.id === input.backupId)
  if (!backup || !box.providerServerId)
    throw new UserError("NOT_FOUND", "This backup is gone. Choose another one.")
  await cancelOpenJob(ctx, box.id, ["start", "stop"])
  const patch = { desiredState: "running", healthy: false, stateChangedAt: ctx.now(), error: null }
  if (!(await setBoxState(ctx, box, "booting", patch)))
    throw new UserError("CONFLICT", "This box changed meanwhile. Look at it again in a minute.")
  try {
    await ctx.providerOf(box).restore(box.providerServerId, backup.id)
  } catch (err) {
    console.error("restore failed", (err as Error).message.slice(0, 200))
    const { state, desiredState, healthy, stateChangedAt } = box
    const before = { desiredState, healthy, stateChangedAt }
    await setBoxState(ctx, { ...box, state: "booting" }, state as BoxState, before)
    throw new UserError(
      "CONFLICT",
      "The backup could not be restored right now. Try again in a few minutes.",
    )
  }
  await ctx.boxEvent(box.id, "restore", new Date(backup.createdAt).toISOString())
  return { ...box, ...patch, state: "booting" }
}

export async function boxProgress(ctx: Ctx, box: BoxRow): Promise<BoxProgress> {
  const events = await ctx.db
    .select()
    .from(boxEvents)
    .where(
      and(eq(boxEvents.boxId, box.id), inArray(boxEvents.kind, ["state", "provider", "install"])),
    )
    .orderBy(asc(boxEvents.at), asc(boxEvents.id))
  let reached: Partial<Record<BoxState, number>> = {}
  let lastActive: BoxState | null = null
  let installing: string | null = null
  for (const e of events) {
    if (e.kind === "install") {
      installing = installLabel(e.message)
      continue
    }
    if (e.kind === "provider") {
      // The wait counts from the server that exists, not from attempts before it.
      reached.provisioning = e.at
      continue
    }
    const s = e.message as BoxState
    if (s === "requested") {
      // a retry starts over
      reached = {}
      installing = null
    }
    reached[s] = e.at
    if (s !== "failed") lastActive = s
  }
  const { steps, etaSeconds } = progressSteps(box, reached, lastActive, ctx.now())
  return {
    box: await toApiBox(ctx, box),
    steps,
    installing: box.state === "converging" ? installing : null,
    etaSeconds,
  }
}

/** Where older boxes, which still have a console, keep what is a settings page now. */
const CONSOLE_PAGES: Partial<Record<BoxPage, string>> = {
  "settings:ai": "/settings/",
  "settings:code": "/settings/",
  "settings:apps": "/toolkit/",
  "settings:skills": "/toolkit/",
  "settings:browser": "/desktop/",
}

function pagePath(ctx: Ctx, box: BoxRow, page: BoxPage, autonomy?: Autonomy) {
  if (page === "setup" || !box.onboardingComplete) {
    if (!box.setupInApp) return "/onboarding"
    if (!ctx.cfg.journey) return "/hermes/setup"
    // The new journey plays the introduction in the panel while the box is built.
    return `/hermes/setup?intro=seen${autonomy ? `&autonomy=${autonomy}` : ""}`
  }
  if (page === "board") return "/hermes/"
  if (page === "update") return "/hermes/settings?section=about"
  const old = box.setupInApp ? undefined : CONSOLE_PAGES[page]
  const section = page.split(":")[1]
  return old ?? (section ? `/hermes/settings?section=${section}` : "/hermes/settings")
}

/** The ticket names the owner and, when it is somebody else of the team, who really asks. */
/** Who a ticket is for: the owner of the box, and who it is when that is somebody of the team. */
export const ticketPerson = ({
  customer,
  user,
  role,
}: Pick<SessionInfo, "customer" | "user" | "role">) => ({
  sub: customer.userId,
  ...(role !== "owner" && {
    member: user.id,
    memberName: user.name || user.email,
    memberRole: role,
    memberEmail: user.email,
  }),
})

export async function openUrl(
  ctx: Ctx,
  box: BoxRow,
  { customer, user, role }: Pick<SessionInfo, "customer" | "user" | "role">,
  page: BoxPage = "board",
  autonomy?: Autonomy,
) {
  const { openable, host } = await toApiBox(ctx, box)
  const key = await ctx.claimKey()
  if (!openable || !box.endpointId || !key)
    throw new UserError(
      "PRECONDITION_FAILED",
      "Opening boxes from the panel is not available yet. We will email you when it is.",
    )
  const path = pagePath(ctx, box, page, autonomy)
  const { id: boxId, endpointId } = box
  return {
    url: await openLink(ctx, key, host, {
      ...ticketPerson({ customer, user, role }),
      boxId,
      endpointId,
      path,
    }),
  }
}

const BUILDING: BoxState[] = ["provisioning", "booting", "converging"]

/** Where the panel sends a signed-in user (frame flow). */
export async function nextStep(ctx: Ctx, customerId: string): Promise<Pick<Me, "next" | "boxId">> {
  const live = (await listBoxes(ctx, customerId)).filter((b) => b.desiredState !== "deleted")
  if (live.length === 0) return { next: "new-box", boxId: null }
  // Another order, paid or left open, must not keep the customer from a box they already have.
  if (live.some((b) => b.readyAt)) return { next: "boxes", boxId: null }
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
