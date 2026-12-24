import type { Billing, SubscriptionStatus } from "@workspace/cloud-contract"
import { SIZES, TRIAL_DAYS } from "@workspace/cloud-contract"
import { boxes, customers, stripeEvents, subscriptions, users } from "@workspace/cloud-db"
import { and, asc, desc, eq, gt, inArray, isNull, lt, ne } from "drizzle-orm"
import type { CustomerRow, UserRow } from "../auth/session"
import {
  LIVE_STATUSES,
  ownedBox,
  subscriptionForBox,
  trialAvailable,
  UserError,
} from "../boxes/service"
import type { BoxRow, SubscriptionRow } from "../boxes/state"
import type { Ctx } from "../ctx"
import { sendMail } from "../lib/mail"
import { StripeError, stripe } from "./stripe"

/** Global cap on concurrent trials (cloud.md §7 abuse). */
export const MAX_CONCURRENT_TRIALS = 100

const STATUSES: SubscriptionStatus[] = [
  "incomplete",
  "trialing",
  "active",
  "past_due",
  "canceled",
  "unpaid",
]

/** Stripe has more statuses than we show; map the rest onto ours. */
export function mapStatus(status: string): SubscriptionStatus {
  if ((STATUSES as string[]).includes(status)) return status as SubscriptionStatus
  if (status === "incomplete_expired") return "canceled"
  if (status === "paused") return "past_due"
  return "incomplete"
}

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString())

/** Statuses the customer has to act on come first, ended ones last. */
const BY_URGENCY = ["past_due", "unpaid", "trialing", "active", "incomplete", "canceled"]

/** The subscription of the customer that matters most right now. */
async function primarySubscription(ctx: Ctx, customerId: string): Promise<SubscriptionRow | null> {
  const rows = await ctx.db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.customerId, customerId))
    .orderBy(desc(subscriptions.updatedAt))
  const rank = (sub: SubscriptionRow) => BY_URGENCY.indexOf(sub.status)
  return rows.sort((a, b) => rank(a) - rank(b))[0] ?? null
}

export async function getBilling(ctx: Ctx, customer: CustomerRow): Promise<Billing> {
  const sub = await primarySubscription(ctx, customer.id)
  return {
    status: sub ? mapStatus(sub.status) : "none",
    trialEndsAt: iso(sub?.trialEnd ?? null),
    currentPeriodEnd: iso(sub?.currentPeriodEnd ?? null),
    cancelAtPeriodEnd: sub?.cancelAtPeriodEnd ?? false,
    configured: ctx.cfg.stripe !== null,
    trialAvailable: await trialAvailable(ctx, customer),
    trialRefused: customer.abuseFlag && !LIVE_STATUSES.includes(sub?.status ?? ""),
  }
}

async function ensureStripeCustomer(ctx: Ctx, user: UserRow, customer: CustomerRow) {
  if (customer.stripeCustomerId) return customer.stripeCustomerId
  const created = await stripe<{ id: string }>(
    ctx,
    "POST",
    "/customers",
    { email: user.email, name: user.name, metadata: { customer_id: customer.id } },
    `customer-${customer.id}`,
  )
  await ctx.db
    .update(customers)
    .set({ stripeCustomerId: created.id })
    .where(eq(customers.id, customer.id))
  return created.id
}

/**
 * Closes the open checkout of a box, so it cannot be paid any more. When it was paid a moment ago,
 * its subscription is applied right away instead of waiting for the webhook.
 */
export async function closeCheckout(ctx: Ctx, box: BoxRow) {
  if (!box.checkoutSessionId || !ctx.cfg.stripe) return
  const path = `/checkout/sessions/${encodeURIComponent(box.checkoutSessionId)}`
  try {
    await stripe(ctx, "POST", `${path}/expire`)
  } catch (err) {
    // 400: no longer open. 404: made with other keys.
    if (!(err instanceof StripeError) || ![400, 404].includes(err.status)) throw err
    if (err.status === 400) {
      const session = await stripe<{ subscription?: string | null }>(ctx, "GET", path)
      if (session.subscription) await syncSubscription(ctx, session.subscription)
    }
  }
  await ctx.db.update(boxes).set({ checkoutSessionId: null }).where(eq(boxes.id, box.id))
}

/** Stripe Checkout for one box: a new one, or one whose subscription ended (reactivation). */
export async function createCheckout(
  ctx: Ctx,
  user: UserRow,
  customer: CustomerRow,
  boxId: string,
) {
  if (!ctx.cfg.stripe)
    throw new UserError("PRECONDITION_FAILED", "Billing is not configured yet. Try again later.")
  // Live money for a simulated box would be a scam.
  if (ctx.cfg.provider === "fake" && /^(sk|rk)_live_/.test(ctx.cfg.stripe.secretKey))
    throw new UserError("PRECONDITION_FAILED", "Boxes are not for sale yet. Try again later.")
  const box = await ownedBox(ctx, customer.id, boxId)
  if (box.desiredState === "deleted") throw new UserError("CONFLICT", "This box is being deleted.")
  await closeCheckout(ctx, box)
  const status = (await subscriptionForBox(ctx, box.id))?.status
  if (status === "trialing" || status === "active")
    throw new UserError("CONFLICT", "This box already has a subscription.")
  if (status === "past_due" || status === "unpaid")
    throw new UserError("CONFLICT", "The last payment failed. Update your card in Billing.")

  // closeCheckout may just have applied the first trial of this customer.
  const current = await ctx.db.query.customers.findFirst({ where: eq(customers.id, customer.id) })
  const trial = await trialAvailable(ctx, current ?? customer)
  if (trial) {
    const trials = await ctx.db
      .select({ id: subscriptions.id })
      .from(subscriptions)
      .where(eq(subscriptions.status, "trialing"))
      .limit(MAX_CONCURRENT_TRIALS)
    if (trials.length >= MAX_CONCURRENT_TRIALS)
      throw new UserError(
        "PRECONDITION_FAILED",
        "New trials are paused right now. Please try again later.",
      )
  }

  const stripeCustomer = await ensureStripeCustomer(ctx, user, customer)
  const app = ctx.cfg.appUrl
  const isNew = box.state === "requested"
  const session = await stripe<{ id: string; url: string }>(ctx, "POST", "/checkout/sessions", {
    mode: "subscription",
    customer: stripeCustomer,
    client_reference_id: box.id,
    line_items: [{ price: ctx.cfg.stripe.price, quantity: 1 }],
    payment_method_collection: "always",
    // Only cards (with Apple Pay and Google Pay): "one trial per card" needs the card's fingerprint.
    payment_method_types: ["card"],
    wallet_options: { link: { display: "never" } },
    success_url: isNew ? `${app}/boxes/provisioning?id=${box.id}` : `${app}/boxes`,
    cancel_url: isNew ? `${app}/new?box=${box.id}` : `${app}/boxes`,
    metadata: { box_id: box.id, customer_id: customer.id },
    subscription_data: {
      description: `Agentbox ${box.name}`,
      metadata: { box_id: box.id, customer_id: customer.id },
      ...(trial
        ? {
            trial_period_days: TRIAL_DAYS,
            trial_settings: { end_behavior: { missing_payment_method: "cancel" } },
          }
        : {}),
    },
  })
  await ctx.db
    .update(boxes)
    .set({ checkoutSessionId: session.id, desiredState: "running", updatedAt: ctx.now() })
    .where(and(eq(boxes.id, box.id), ne(boxes.desiredState, "deleted")))
  await ctx.audit("billing.checkout", user.id, box.id, trial ? "trial" : "no-trial")
  return { url: session.url }
}

export async function createPortal(ctx: Ctx, customer: CustomerRow) {
  if (!ctx.cfg.stripe)
    throw new UserError("PRECONDITION_FAILED", "Billing is not configured yet. Try again later.")
  if (!customer.stripeCustomerId)
    throw new UserError(
      "PRECONDITION_FAILED",
      "You have no billing account yet. Start a box first.",
    )
  const session = await stripe<{ url: string }>(ctx, "POST", "/billing_portal/sessions", {
    customer: customer.stripeCustomerId,
    return_url: `${ctx.cfg.appUrl}/billing`,
  })
  return { url: session.url }
}

/** Cancels in Stripe right away; one that is already gone counts as canceled. */
async function cancelInStripe(ctx: Ctx, id: string) {
  if (!ctx.cfg.stripe) return
  try {
    await stripe(ctx, "DELETE", `/subscriptions/${encodeURIComponent(id)}`)
  } catch (err) {
    if (!isGone(err)) throw err
  }
}

const isGone = (err: unknown) => err instanceof StripeError && err.status === 404

/** Ends every subscription of a box or a customer right away. */
export async function cancelSubscriptions(
  ctx: Ctx,
  of: { boxId: string } | { customerId: string },
) {
  const owner =
    "boxId" in of ? eq(subscriptions.boxId, of.boxId) : eq(subscriptions.customerId, of.customerId)
  const rows = await ctx.db
    .select()
    .from(subscriptions)
    .where(and(owner, ne(subscriptions.status, "canceled")))
  for (const sub of rows) {
    await cancelInStripe(ctx, sub.id)
    await markCanceled(ctx, sub.id)
  }
}

async function markCanceled(ctx: Ctx, id: string) {
  const now = ctx.now()
  await ctx.db
    .update(subscriptions)
    .set({ status: "canceled", statusChangedAt: now, updatedAt: now })
    .where(and(eq(subscriptions.id, id), ne(subscriptions.status, "canceled")))
}

/** Deletes the Stripe customer with its cards and address (account deletion). */
export async function deleteStripeCustomer(ctx: Ctx, customer: CustomerRow) {
  if (!ctx.cfg.stripe || !customer.stripeCustomerId) return
  try {
    await stripe(ctx, "DELETE", `/customers/${encodeURIComponent(customer.stripeCustomerId)}`)
  } catch (err) {
    if (!isGone(err)) throw err
  }
}

// ---- subscriptions, as Stripe has them ------------------------------------------------------

interface StripeSubscription {
  id: string
  customer: string
  status: string
  trial_end?: number | null
  current_period_end?: number | null
  cancel_at_period_end?: boolean
  /** The billing portal sets this date and leaves `cancel_at_period_end` false. */
  cancel_at?: number | null
  latest_invoice?: string | null
  metadata?: Record<string, string>
  default_payment_method?: string | null
  items?: { data?: { current_period_end?: number }[] }
}

const ms = (seconds: number | null | undefined) => (seconds ? seconds * 1000 : null)

async function customerByStripeId(ctx: Ctx, stripeId: unknown) {
  if (typeof stripeId !== "string" || !stripeId) return undefined
  return ctx.db.query.customers.findFirst({ where: eq(customers.stripeCustomerId, stripeId) })
}

/**
 * Reads a subscription from Stripe and applies it. Events only say that something changed: they
 * come late, twice and in any order, so their content is never used.
 */
export async function syncSubscription(ctx: Ctx, id: string) {
  let sub: StripeSubscription
  try {
    sub = await stripe(ctx, "GET", `/subscriptions/${encodeURIComponent(id)}`)
  } catch (err) {
    if (!isGone(err)) throw err
    return markCanceled(ctx, id)
  }
  await applySubscription(ctx, sub)
}

async function applySubscription(ctx: Ctx, sub: StripeSubscription) {
  const customer =
    (await customerByStripeId(ctx, sub.customer)) ??
    (await ctx.db.query.customers.findFirst({
      where: eq(customers.id, sub.metadata?.customer_id ?? ""),
    }))
  if (!customer) {
    console.warn("stripe: subscription for unknown customer")
    return
  }
  const now = ctx.now()
  const existing = await ctx.db.query.subscriptions.findFirst({
    where: eq(subscriptions.id, sub.id),
  })
  // Made by hand in the dashboard: not ours to judge.
  if (!existing && !sub.metadata?.box_id) {
    console.warn("stripe: subscription without a box", sub.id)
    return
  }
  let status = mapStatus(sub.status)
  // Once linked, a subscription keeps its box (a refused one stays without).
  let boxId = existing ? existing.boxId : (sub.metadata?.box_id ?? null)
  if (LIVE_STATUSES.includes(status) && !(await canPayFor(ctx, customer, boxId, sub.id))) {
    await refundPayments(ctx, sub)
    await cancelInStripe(ctx, sub.id)
    await ctx.audit("billing.refused", customer.userId, sub.id)
    status = "canceled"
    boxId = null
  } else if (status === "trialing" && (await isRepeatedTrial(ctx, customer, sub))) {
    await cancelInStripe(ctx, sub.id)
    status = "canceled"
  }
  const values = {
    customerId: customer.id,
    boxId,
    status,
    trialEnd: ms(sub.trial_end),
    currentPeriodEnd: ms(sub.current_period_end ?? sub.items?.data?.[0]?.current_period_end),
    cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end || sub.cancel_at),
    updatedAt: now,
    ...(existing?.status === status ? {} : { statusChangedAt: now }),
  }
  await ctx.db
    .insert(subscriptions)
    .values({ id: sub.id, statusChangedAt: now, ...values })
    .onConflictDoUpdate({ target: subscriptions.id, set: values })
  if (existing?.status !== status)
    await ctx.audit("billing.status", customer.userId, sub.id, status)
}

/** Whether a live subscription has a box to pay for that no other subscription pays for. */
async function canPayFor(ctx: Ctx, customer: CustomerRow, boxId: string | null, subId: string) {
  if (!boxId) return false
  const [box] = await ctx.db
    .select({ id: boxes.id })
    .from(boxes)
    .innerJoin(customers, eq(customers.id, boxes.customerId))
    .innerJoin(users, eq(users.id, customers.userId))
    .where(
      and(
        eq(boxes.id, boxId),
        eq(boxes.customerId, customer.id),
        ne(boxes.desiredState, "deleted"),
        isNull(boxes.deletedAt),
        isNull(users.deletedAt),
      ),
    )
    .limit(1)
  if (!box) return false
  const [other] = await ctx.db
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(
      and(
        eq(subscriptions.boxId, boxId),
        ne(subscriptions.id, subId),
        inArray(subscriptions.status, LIVE_STATUSES),
      ),
    )
    .limit(1)
  return !other
}

/** Pays back the latest invoice. Runs before the cancellation, so a retry finds what is left. */
async function refundPayments(ctx: Ctx, sub: StripeSubscription) {
  if (!ctx.cfg.stripe || !sub.latest_invoice) return
  const invoice = encodeURIComponent(sub.latest_invoice)
  const { data } = await stripe<{ data: { payment?: { payment_intent?: string } }[] }>(
    ctx,
    "GET",
    `/invoice_payments?invoice=${invoice}&status=paid`,
  )
  for (const { payment } of data) {
    if (!payment?.payment_intent) continue
    try {
      await stripe(ctx, "POST", "/refunds", { payment_intent: payment.payment_intent })
    } catch (err) {
      const refused =
        err instanceof StripeError && err.status >= 400 && err.status < 500 && err.status !== 429
      if (!refused) throw err
      if (err.code === "charge_already_refunded") continue
      // For example a disputed charge: it must not keep the subscription from ending.
      console.error("refund refused, look at it by hand", sub.id, err.code)
      await ctx.audit("billing.refund_failed", null, sub.id, err.code)
    }
  }
}

/** One trial per card: remembers the card and says whether another customer had a trial with it. */
async function isRepeatedTrial(ctx: Ctx, customer: CustomerRow, sub: StripeSubscription) {
  if (customer.abuseFlag) return true
  let fingerprint = customer.cardFingerprint
  if (!fingerprint && sub.default_payment_method && ctx.cfg.stripe) {
    const pm = await stripe<{ card?: { fingerprint?: string } }>(
      ctx,
      "GET",
      `/payment_methods/${encodeURIComponent(sub.default_payment_method)}`,
    )
    fingerprint = pm.card?.fingerprint ?? null
  }
  const [other] = fingerprint
    ? await ctx.db
        .select({ id: customers.id })
        .from(customers)
        .where(and(eq(customers.cardFingerprint, fingerprint), ne(customers.id, customer.id)))
        .limit(1)
    : []
  const repeated = Boolean(other) && !customer.cardFingerprint
  await ctx.db
    .update(customers)
    .set({ trialUsed: true, cardFingerprint: fingerprint, abuseFlag: repeated })
    .where(eq(customers.id, customer.id))
  if (repeated) await ctx.audit("abuse.trial_card_reused", customer.userId, sub.id)
  return repeated
}

const RESYNC_AFTER_MS = 6 * 60 * 60_000

/** Catches up with Stripe in case webhooks were lost (janitor). */
export async function resyncSubscriptions(ctx: Ctx) {
  if (!ctx.cfg.stripe) return
  const stale = await ctx.db
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(
      and(
        ne(subscriptions.status, "canceled"),
        lt(subscriptions.updatedAt, ctx.now() - RESYNC_AFTER_MS),
      ),
    )
    .orderBy(asc(subscriptions.updatedAt))
    .limit(20)
  for (const { id } of stale)
    await syncSubscription(ctx, id).catch(() => console.warn("resync failed", id))
}

const REMIND_BEFORE_MS = 2 * 24 * 60 * 60_000

/** Tells customers two days ahead that their trial turns into a paid subscription (janitor). */
export async function sendTrialReminders(ctx: Ctx) {
  if (!ctx.cfg.mail) return
  const now = ctx.now()
  const due = await ctx.db
    .update(subscriptions)
    .set({ remindedAt: now })
    .where(
      and(
        eq(subscriptions.status, "trialing"),
        eq(subscriptions.cancelAtPeriodEnd, false),
        isNull(subscriptions.remindedAt),
        gt(subscriptions.trialEnd, now),
        lt(subscriptions.trialEnd, now + REMIND_BEFORE_MS),
      ),
    )
    .returning()
  for (const sub of due) {
    const box = await ctx.db.query.boxes.findFirst({ where: eq(boxes.id, sub.boxId ?? "") })
    if (!box) continue
    const date = new Date(sub.trialEnd ?? now).toLocaleDateString("en-GB", { dateStyle: "long" })
    const price = SIZES[box.size as keyof typeof SIZES].priceEur
    await sendMail(ctx, sub.customerId, `trial-${sub.id}`, {
      subject: `Your trial of ${box.name} ends on ${date}`,
      text: [
        `Your free trial ends on ${date}. After that the box costs €${price} per month, charged to your card.`,
        `Nothing to do if you want to keep it. To cancel before then, open Billing: ${ctx.cfg.appUrl}/billing`,
      ],
    })
  }
}

// ---- webhooks ------------------------------------------------------------------------------

export interface StripeEvent {
  id: string
  type: string
  data: { object: Record<string, unknown> }
}

/**
 * Processes a verified event. The id is recorded last, so a crash halfway makes Stripe deliver it
 * again; running twice is harmless. Returns false for a duplicate delivery.
 */
export async function handleStripeEvent(ctx: Ctx, event: StripeEvent): Promise<boolean> {
  const known = await ctx.db.query.stripeEvents.findFirst({ where: eq(stripeEvents.id, event.id) })
  if (known) return false
  await applyStripeEvent(ctx, event)
  const [recorded] = await ctx.db
    .insert(stripeEvents)
    .values({ id: event.id, type: event.type, processedAt: ctx.now() })
    .onConflictDoNothing()
    .returning({ id: stripeEvents.id })
  return Boolean(recorded)
}

async function applyStripeEvent(ctx: Ctx, event: StripeEvent) {
  const obj = event.data.object
  switch (event.type) {
    case "checkout.session.completed":
      if (typeof obj.subscription === "string") await syncSubscription(ctx, obj.subscription)
      break
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
      await syncSubscription(ctx, String(obj.id))
      break
    case "invoice.payment_failed":
      await paymentFailed(ctx, obj as unknown as StripeInvoice)
      break
  }
}

interface StripeInvoice {
  id: string
  customer: string
  attempt_count?: number
  billing_reason?: string
  parent?: { subscription_details?: { subscription?: string } | null } | null
}

async function paymentFailed(ctx: Ctx, invoice: StripeInvoice) {
  const customer = await customerByStripeId(ctx, invoice.customer)
  if (!customer) return
  const subscription = invoice.parent?.subscription_details?.subscription
  await ctx.audit("billing.payment_failed", customer.userId, subscription)
  // Stripe retries a card several times, and Checkout itself reports a failed first payment.
  if ((invoice.attempt_count ?? 1) > 1 || invoice.billing_reason === "subscription_create") return
  await sendMail(ctx, customer.id, `payment-${invoice.id}`, {
    subject: "Your payment failed",
    text: [
      "We could not charge your card. Your box keeps running for 7 days, then we power it off.",
      `Update your card here: ${ctx.cfg.appUrl}/billing`,
    ],
  })
}

/**
 * Development only (`POST /api/dev/start-trial`): marks the box's subscription as trialing the
 * way a webhook would, without Stripe.
 */
export async function startDevTrial(ctx: Ctx, customer: CustomerRow, boxId: string) {
  if (!ctx.cfg.dev) throw new Error("dev only")
  const box = await ownedBox(ctx, customer.id, boxId)
  const { status = "" } = (await subscriptionForBox(ctx, box.id)) ?? {}
  if (box.state !== "requested" || LIVE_STATUSES.includes(status))
    throw new UserError("CONFLICT", "This box already has a subscription.")
  const trialEnd = Math.floor(ctx.now() / 1000) + TRIAL_DAYS * 86400
  await applySubscription(ctx, {
    id: `sub_dev_${box.id}`,
    customer: customer.stripeCustomerId ?? "",
    status: "trialing",
    trial_end: trialEnd,
    current_period_end: trialEnd,
    metadata: { box_id: box.id, customer_id: customer.id },
  })
}
