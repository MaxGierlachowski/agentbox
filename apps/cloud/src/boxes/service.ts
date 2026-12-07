// What the panel can do with boxes. Changes only set the desired state and wake the reconciler.
// The subscription decides whether boxes may run and how many (cloud.md §4, src/billing).

import type { Box, CreateBox, DesiredState } from "@workspace/cloud-contract"
import {
  boxes,
  customers,
  type SubscriptionStatus,
  subscriptions,
  type Tx,
} from "@workspace/cloud-db"
import { and, count, desc, eq, exists, ne, sql } from "drizzle-orm"
import type { Deps } from "../deps"
import { enqueue, quantityKey, reconcileKey } from "../jobs"
import { type BoxRow, event, loadBox } from "./state"

export class BoxError extends Error {
  constructor(
    readonly code: "NOT_FOUND" | "CONFLICT" | "FORBIDDEN",
    message: string,
  ) {
    super(message)
  }
}

export type Customer = typeof customers.$inferSelect
const TRIAL_CAP_LOCK = 7312

export type Subscription = typeof subscriptions.$inferSelect

export const BOX_QUOTA = 3
export const TRIAL_BOX_QUOTA = 1

/** Statuses in which boxes run (past_due during its grace period, cloud.md §4). */
const RUNNING_STATUSES: SubscriptionStatus[] = ["trialing", "active", "past_due"]

/** Whether the customer may have running boxes at all, from the latest subscription. */
export const canRunBoxes = (customer: Customer, sub: Subscription | null) =>
  !customer.abuseFlag && sub != null && RUNNING_STATUSES.includes(sub.status)

export const boxQuota = (status: SubscriptionStatus | null) =>
  status === "trialing"
    ? TRIAL_BOX_QUOTA
    : status && RUNNING_STATUSES.includes(status)
      ? BOX_QUOTA
      : 0

export async function customerFor(d: Deps, userId: string, tx: Tx = d.db) {
  await tx
    .insert(customers)
    .values({ id: d.ids.id("cus"), userId, createdAt: d.clock.now() })
    .onConflictDoNothing({ target: customers.userId })
  const [c] = await tx.select().from(customers).where(eq(customers.userId, userId))
  if (!c) throw new Error("customer missing")
  return c
}

/** The customer's newest subscription (an old canceled one stays behind a new one). */
export async function subscriptionOf(d: Deps, customerId: string, tx: Tx = d.db) {
  const [s] = await tx
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.customerId, customerId))
    .orderBy(desc(subscriptions.createdAt), desc(subscriptions.id))
    .limit(1)
  return s ?? null
}

const notDeleted = ne(boxes.state, "deleted")

export async function boxesUsed(tx: Tx, customerId: string) {
  const [r] = await tx
    .select({ n: count() })
    .from(boxes)
    .where(and(eq(boxes.customerId, customerId), notDeleted))
  return r?.n ?? 0
}

/** Boxes of customers in their trial right now, across all customers. */
async function trialBoxes(tx: Tx) {
  const [r] = await tx
    .select({ n: count() })
    .from(boxes)
    .where(
      and(
        notDeleted,
        exists(
          tx
            .select({ one: sql`1` })
            .from(subscriptions)
            .where(
              and(
                eq(subscriptions.customerId, boxes.customerId),
                eq(subscriptions.status, "trialing"),
              ),
            ),
        ),
      ),
    )
  return r?.n ?? 0
}

export async function createBox(d: Deps, userId: string, input: CreateBox) {
  return d.db.transaction(async (tx) => {
    const customer = await customerFor(d, userId, tx)
    // Serialises concurrent creates of one customer so the quota holds.
    await tx.select().from(customers).where(eq(customers.id, customer.id)).for("update")
    const sub = await subscriptionOf(d, customer.id, tx)
    if (!canRunBoxes(customer, sub))
      throw new BoxError("FORBIDDEN", "Start a subscription to create boxes.")
    const quota = boxQuota(sub?.status ?? null)
    if ((await boxesUsed(tx, customer.id)) >= quota)
      throw new BoxError(
        "CONFLICT",
        `You can have ${quota} box${quota === 1 ? "" : "es"} at a time.`,
      )
    if (sub?.status === "trialing") {
      // Serialises trial creates across customers so the global cap holds.
      await tx.execute(sql`select pg_advisory_xact_lock(${TRIAL_CAP_LOCK})`)
      if ((await trialBoxes(tx)) >= d.config.trialBoxCap) {
        d.log.warn("box.trial_cap_reached", { customer_id: customer.id })
        throw new BoxError(
          "CONFLICT",
          "Trial boxes are fully booked right now. Please try again in a few hours.",
        )
      }
    }
    const now = d.clock.now()
    const [box] = await tx
      .insert(boxes)
      .values({
        id: d.ids.id("box"),
        customerId: customer.id,
        name: input.name,
        slug: d.ids.slug(),
        size: input.size,
        location: input.location,
        state: "requested",
        desiredState: "running",
        stateChangedAt: now,
        createdAt: now,
      })
      .returning()
    if (!box) throw new Error("insert failed")
    await event(tx, d, box.id, "created", { to: "requested" })
    await enqueue(tx, d, { kind: "reconcile", key: reconcileKey(box.id), boxId: box.id })
    await enqueue(tx, d, { kind: "quantity", key: quantityKey(customer.id) })
    d.log.info("box.created", { box_id: box.id, customer_id: customer.id })
    return box
  })
}

export async function listBoxes(d: Deps, userId: string) {
  const customer = await customerFor(d, userId)
  return d.db
    .select()
    .from(boxes)
    .where(and(eq(boxes.customerId, customer.id), notDeleted))
    .orderBy(boxes.createdAt)
}

export async function ownBox(d: Deps, userId: string, boxId: string) {
  const customer = await customerFor(d, userId)
  const box = await loadBox(d.db, boxId)
  if (!box || box.customerId !== customer.id || box.state === "deleted")
    throw new BoxError("NOT_FOUND", "No such box.")
  return box
}

/** Which states each request is accepted in. */
const ALLOWED: Record<DesiredState, (b: BoxRow) => boolean> = {
  running: (b) => b.state === "stopped" || (b.state === "ready" && b.desiredState === "stopped"),
  stopped: (b) => b.state === "ready",
  deleted: () => true,
}

export async function setDesired(d: Deps, userId: string, boxId: string, desired: DesiredState) {
  const box = await ownBox(d, userId, boxId)
  if (box.desiredState === desired || box.desiredState === "deleted") return box
  if (!ALLOWED[desired](box))
    throw new BoxError("CONFLICT", `The box is ${box.state}; it cannot be ${desired} now.`)
  if (desired === "running") {
    const customer = await customerFor(d, userId)
    if (!canRunBoxes(customer, await subscriptionOf(d, customer.id)))
      throw new BoxError("FORBIDDEN", "Your subscription does not allow running boxes right now.")
  }
  return d.db.transaction(async (tx) => {
    const [row] = await tx
      .update(boxes)
      .set({ desiredState: desired })
      .where(eq(boxes.id, box.id))
      .returning()
    await event(tx, d, box.id, `desired_${desired}`)
    await enqueue(tx, d, { kind: "reconcile", key: reconcileKey(box.id), boxId: box.id })
    if (desired === "deleted")
      await enqueue(tx, d, { kind: "quantity", key: quantityKey(box.customerId) })
    return row ?? box
  })
}

export async function openUrl(d: Deps, userId: string, boxId: string) {
  const box = await ownBox(d, userId, boxId)
  if (box.state !== "ready") throw new BoxError("CONFLICT", "The box is not ready yet.")
  return `https://${box.slug}.${d.config.boxDomain}/`
}

export const toBox = (b: BoxRow): Box => ({
  id: b.id,
  name: b.name,
  slug: b.slug,
  size: b.size as Box["size"],
  location: b.location as Box["location"],
  state: b.state,
  desiredState: b.desiredState,
  lastError: b.state === "failed" ? b.lastError : null,
  agentboxVersion: b.agentboxVersion,
  healthy: b.healthy,
  onboardingComplete: b.onboardingComplete,
  lastSeenAt: b.lastSeenAt?.toISOString() ?? null,
  createdAt: b.createdAt.toISOString(),
})
