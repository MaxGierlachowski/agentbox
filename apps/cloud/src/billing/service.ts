// Subscription state from Stripe and what it does to boxes (cloud.md §4), the trial rules
// (cloud.md §7), Checkout, the portal and the quantity that follows the number of boxes.
//
//   trialing, active   boxes run (1 box in the trial, 3 when paying)
//   past_due           boxes run; the panel shows a banner; after 7 days → suspended
//   suspended          boxes stopped and cannot be started; disks deleted after 30 days
//   canceled           the same as suspended
import type { BoxSize, DesiredState } from "@workspace/cloud-contract"
import {
  boxes,
  customers,
  type SubscriptionStatus,
  subscriptions,
  trialClaims,
  users,
} from "@workspace/cloud-db"
import { and, count, eq, inArray, isNull, lte, ne } from "drizzle-orm"
import type Stripe from "stripe"
import { sha256, type User } from "../api/session"
import { mailboxKey } from "../auth/email"
import {
  boxesUsed,
  boxQuota,
  type Customer,
  canRunBoxes,
  customerFor,
  subscriptionOf,
} from "../boxes/service"
import { event } from "../boxes/state"
import type { Deps } from "../deps"
import { enqueue, reconcileKey } from "../jobs"
import { idOf, type SubscriptionInfo } from "./billing"

const DAY_MS = 86_400_000
export const TRIAL_DAYS = 7
/** How long past_due keeps boxes running. */
export const GRACE_MS = 7 * DAY_MS
/** How long the disks of stopped boxes are kept after suspension or cancellation. */
export const RETAIN_MS = 30 * DAY_MS
export const BILLING_INTERVAL_MS = 15 * 60_000

export class BillingError extends Error {
  constructor(
    readonly code: "NOT_FOUND" | "CONFLICT" | "FORBIDDEN",
    message: string,
  ) {
    super(message)
  }
}

/** Our status from Stripe's. `unpaid`, `paused` and `incomplete` stop boxes like suspension. */
export function statusFrom(
  stripe: Stripe.Subscription.Status,
  pastDueSince: Date | null,
  now: Date,
): SubscriptionStatus {
  switch (stripe) {
    case "trialing":
      return "trialing"
    case "active":
      return "active"
    case "past_due":
      return pastDueSince && now.getTime() - pastDueSince.getTime() >= GRACE_MS
        ? "suspended"
        : "past_due"
    case "canceled":
    case "incomplete_expired":
      return "canceled"
    default:
      return "suspended"
  }
}

/** Stores what Stripe says about a subscription and applies it to the customer's boxes. */
export async function syncSubscription(d: Deps, info: SubscriptionInfo) {
  const [customer] = await d.db
    .select()
    .from(customers)
    .where(eq(customers.stripeCustomerId, info.stripeCustomerId))
  if (!customer) {
    d.log.warn("billing.unknown_customer", { subscription: info.id })
    return null
  }
  const now = d.clock.now()
  const [prev] = await d.db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.stripeSubscriptionId, info.id))
  const pastDueSince = info.status === "past_due" ? (prev?.pastDueSince ?? now) : null
  const status = statusFrom(info.status, pastDueSince, now)
  const inactive = status === "suspended" || status === "canceled"
  const values = {
    status,
    stripeStatus: info.status,
    trialEnd: info.trialEnd,
    currentPeriodEnd: info.currentPeriodEnd,
    pastDueSince,
    inactiveSince: inactive ? (prev?.inactiveSince ?? now) : null,
    updatedAt: now,
  }
  await d.db
    .insert(subscriptions)
    .values({
      id: d.ids.id("sub"),
      customerId: customer.id,
      stripeSubscriptionId: info.id,
      createdAt: now,
      ...values,
    })
    .onConflictDoUpdate({ target: subscriptions.stripeSubscriptionId, set: values })
  if (prev?.status !== status)
    d.log.info("billing.subscription", {
      customer_id: customer.id,
      from: prev?.status ?? null,
      to: status,
    })
  await enforce(d, customer.id)
  return customer
}

/**
 * Stops the boxes of a customer who may not run any, and deletes them once the subscription has
 * been inactive for 30 days. Idempotent; the reconciler does the work.
 */
export async function enforce(d: Deps, customerId: string) {
  const [customer] = await d.db.select().from(customers).where(eq(customers.id, customerId))
  const sub = await subscriptionOf(d, customerId)
  if (!customer || canRunBoxes(customer, sub)) return
  const since = sub?.inactiveSince
  const expired = since != null && d.clock.now().getTime() - since.getTime() >= RETAIN_MS
  const want: DesiredState = expired ? "deleted" : "stopped"
  const from: DesiredState[] = expired ? ["running", "stopped"] : ["running"]
  await d.db.transaction(async (tx) => {
    const changed = await tx
      .update(boxes)
      .set({ desiredState: want })
      .where(
        and(
          eq(boxes.customerId, customerId),
          ne(boxes.state, "deleted"),
          inArray(boxes.desiredState, from),
        ),
      )
      .returning({ id: boxes.id })
    for (const { id } of changed) {
      await event(tx, d, id, `billing_${want}`, { message: sub?.status ?? "no subscription" })
      await enqueue(tx, d, { kind: "reconcile", key: reconcileKey(id), boxId: id })
    }
    if (changed.length)
      d.log.info(`billing.boxes_${want}`, { customer_id: customerId, boxes: changed.length })
  })
}

/** Every 15 minutes: past_due beyond the grace period turns suspended; expired disks go. */
export async function billingSweep(d: Deps) {
  const now = d.clock.now()
  const overdue = await d.db
    .update(subscriptions)
    .set({ status: "suspended", inactiveSince: now, updatedAt: now })
    .where(
      and(
        eq(subscriptions.status, "past_due"),
        lte(subscriptions.pastDueSince, new Date(now.getTime() - GRACE_MS)),
      ),
    )
    .returning({ customerId: subscriptions.customerId })
  const expired = await d.db
    .selectDistinct({ customerId: boxes.customerId })
    .from(boxes)
    .innerJoin(subscriptions, eq(subscriptions.customerId, boxes.customerId))
    .where(
      and(
        ne(boxes.state, "deleted"),
        ne(boxes.desiredState, "deleted"),
        lte(subscriptions.inactiveSince, new Date(now.getTime() - RETAIN_MS)),
      ),
    )
  for (const { customerId } of overdue) d.log.warn("billing.suspended", { customer_id: customerId })
  for (const id of new Set([...overdue, ...expired].map((r) => r.customerId))) await enforce(d, id)
}

// Trials: one per card fingerprint, mailbox and GitHub account. Keys are hashed and outlive accounts.

const claimKey = (kind: "card" | "email" | "github", value: string) => sha256(`${kind}:${value}`)

const identityKeys = (user: User) => [
  claimKey("email", mailboxKey(user.email)),
  ...(user.githubId ? [claimKey("github", user.githubId)] : []),
]

async function claimedByOthers(d: Deps, customerId: string, keys: string[]) {
  return d.db
    .select({ key: trialClaims.key })
    .from(trialClaims)
    .where(and(inArray(trialClaims.key, keys), ne(trialClaims.customerId, customerId)))
}

export async function trialAvailable(d: Deps, customer: Customer, user: User) {
  if (customer.trialUsed || customer.abuseFlag) return false
  return (await claimedByOthers(d, customer.id, identityKeys(user))).length === 0
}

/**
 * After Checkout: records the trial against the card, mailbox and GitHub account. A trial whose
 * card (or identity) already had one elsewhere ends at once, so the first invoice is charged.
 */
async function guardTrial(d: Deps, customer: Customer, info: SubscriptionInfo) {
  if (info.cardFingerprint)
    await d.db
      .update(customers)
      .set({ cardFingerprint: info.cardFingerprint })
      .where(eq(customers.id, customer.id))
  const [user] = await d.db.select().from(users).where(eq(users.id, customer.userId))
  if (info.status !== "trialing" || !user) return
  const keys = [
    ...identityKeys(user),
    ...(info.cardFingerprint ? [claimKey("card", info.cardFingerprint)] : []),
  ]
  const taken = await claimedByOthers(d, customer.id, keys)
  const now = d.clock.now()
  await d.db
    .insert(trialClaims)
    .values(keys.map((key) => ({ key, customerId: customer.id, createdAt: now })))
    .onConflictDoNothing()
  await d.db.update(customers).set({ trialUsed: true }).where(eq(customers.id, customer.id))
  if (!taken.length) return
  d.log.warn("billing.trial_denied", { customer_id: customer.id, subscription: info.id })
  await d.billing.endTrial(info.id)
  await syncSubscription(d, await d.billing.subscription(info.id))
}

export async function checkoutCompleted(d: Deps, session: Stripe.Checkout.Session) {
  const subscriptionId = idOf(session.subscription)
  const stripeCustomerId = idOf(session.customer)
  if (session.mode !== "subscription" || !subscriptionId) return
  // We create the Stripe customer before Checkout; link it here in case that write was lost.
  if (session.client_reference_id && stripeCustomerId)
    await d.db
      .update(customers)
      .set({ stripeCustomerId })
      .where(and(eq(customers.id, session.client_reference_id), isNull(customers.stripeCustomerId)))
  const info = await d.billing.subscription(subscriptionId)
  const customer = await syncSubscription(d, info)
  if (customer) await guardTrial(d, customer, info)
}

async function stripeCustomerFor(d: Deps, customer: Customer, email: string) {
  if (customer.stripeCustomerId) return customer.stripeCustomerId
  const id = await d.billing.createCustomer({ email, customerId: customer.id })
  await d.db
    .update(customers)
    .set({ stripeCustomerId: id })
    .where(and(eq(customers.id, customer.id), isNull(customers.stripeCustomerId)))
  const [row] = await d.db.select().from(customers).where(eq(customers.id, customer.id))
  return row?.stripeCustomerId ?? id
}

export async function startCheckout(d: Deps, user: User, size: BoxSize) {
  const price = d.config.prices[size]
  if (!price) throw new BillingError("NOT_FOUND", "This box size is not available.")
  const customer = await customerFor(d, user.id)
  if (customer.abuseFlag)
    throw new BillingError("FORBIDDEN", "This account is suspended. Please contact support.")
  const sub = await subscriptionOf(d, customer.id)
  if (sub && sub.status !== "canceled")
    throw new BillingError(
      "CONFLICT",
      "You already have a subscription. Manage it in the billing portal.",
    )
  const trial = await trialAvailable(d, customer, user)
  const url = await d.billing.checkout({
    stripeCustomerId: await stripeCustomerFor(d, customer, user.email),
    customerId: customer.id,
    price,
    trialDays: trial ? TRIAL_DAYS : null,
    successUrl: `${d.config.appUrl}/?checkout=success`,
    cancelUrl: `${d.config.appUrl}/?checkout=canceled`,
  })
  d.log.info("billing.checkout", { customer_id: customer.id, trial })
  return url
}

export async function openPortal(d: Deps, userId: string) {
  const customer = await customerFor(d, userId)
  if (!customer.stripeCustomerId)
    throw new BillingError("NOT_FOUND", "There is no billing account yet.")
  return d.billing.portal({
    stripeCustomerId: customer.stripeCustomerId,
    returnUrl: `${d.config.appUrl}/`,
  })
}

const iso = (t: Date | null | undefined, plusMs = 0) =>
  t ? new Date(t.getTime() + plusMs).toISOString() : null

export async function billingStatus(d: Deps, user: User) {
  const customer = await customerFor(d, user.id)
  const sub = await subscriptionOf(d, customer.id)
  const status = sub?.status ?? null
  const canRun = canRunBoxes(customer, sub)
  return {
    subscription: status,
    trialEndsAt: status === "trialing" ? iso(sub?.trialEnd) : null,
    currentPeriodEnd: iso(sub?.currentPeriodEnd),
    canRunBoxes: canRun,
    trialAvailable:
      (status === null || status === "canceled") && (await trialAvailable(d, customer, user)),
    suspendsAt: status === "past_due" ? iso(sub?.pastDueSince, GRACE_MS) : null,
    deletesAt: iso(sub?.inactiveSince, RETAIN_MS),
    boxQuota: canRun ? boxQuota(status) : 0,
    boxesUsed: await boxesUsed(d.db, customer.id),
  }
}

/**
 * Subscription quantity = boxes per size (boxes being deleted no longer count). The subscription
 * covers at least one standard box, as Checkout started it.
 */
export async function syncQuantity(d: Deps, customerId: string) {
  const sub = await subscriptionOf(d, customerId)
  if (!sub || !["trialing", "active", "past_due"].includes(sub.status)) return
  const rows = await d.db
    .select({ size: boxes.size, n: count() })
    .from(boxes)
    .where(
      and(
        eq(boxes.customerId, customerId),
        ne(boxes.state, "deleted"),
        ne(boxes.desiredState, "deleted"),
      ),
    )
    .groupBy(boxes.size)
  for (const [size, price] of Object.entries(d.config.prices)) {
    if (!price) continue
    const n = rows.find((r) => r.size === size)?.n ?? 0
    await d.billing.setQuantity(
      sub.stripeSubscriptionId,
      price,
      size === "standard" ? Math.max(1, n) : n,
    )
  }
}
