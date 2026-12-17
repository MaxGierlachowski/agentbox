import type { Billing, SubscriptionStatus } from "@workspace/cloud-contract"
import { TRIAL_DAYS } from "@workspace/cloud-contract"
import { customers, stripeEvents, subscriptions } from "@workspace/cloud-db"
import { and, eq, ne } from "drizzle-orm"
import type { CustomerRow, UserRow } from "../auth/session"
import { ownedBox, primarySubscription, subscriptionForBox, UserError } from "../boxes/service"
import { entitlement } from "../boxes/state"
import type { Ctx } from "../ctx"
import { stripe } from "./stripe"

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

export async function getBilling(ctx: Ctx, customerId: string): Promise<Billing> {
  const sub = await primarySubscription(ctx, customerId)
  return {
    status: sub ? mapStatus(sub.status) : "none",
    trialEndsAt: iso(sub?.trialEnd ?? null),
    currentPeriodEnd: iso(sub?.currentPeriodEnd ?? null),
    cancelAtPeriodEnd: sub?.cancelAtPeriodEnd ?? false,
    configured: ctx.cfg.stripe !== null,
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

/** Stripe Checkout for one box: subscription, card required, 7 day trial once per customer. */
export async function createCheckout(
  ctx: Ctx,
  user: UserRow,
  customer: CustomerRow,
  boxId: string,
) {
  if (!ctx.cfg.stripe)
    throw new UserError("PRECONDITION_FAILED", "Billing is not configured yet. Try again later.")
  if (customer.abuseFlag)
    throw new UserError("FORBIDDEN", "We could not start a subscription. Contact support.")
  const box = await ownedBox(ctx, customer.id, boxId)
  if (box.state !== "requested" || box.desiredState === "deleted")
    throw new UserError("CONFLICT", "This box already has a subscription.")
  if (entitlement(await subscriptionForBox(ctx, box.id), ctx.now()) === "run")
    throw new UserError("CONFLICT", "This box already has a subscription.")

  const earlier = await ctx.db
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(eq(subscriptions.customerId, customer.id))
    .limit(1)
  const trial = !customer.trialUsed && earlier.length === 0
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
  const session = await stripe<{ url: string }>(ctx, "POST", "/checkout/sessions", {
    mode: "subscription",
    customer: stripeCustomer,
    client_reference_id: box.id,
    line_items: [{ price: ctx.cfg.stripe.price, quantity: 1 }],
    payment_method_collection: "always",
    success_url: `${app}/boxes/provisioning?id=${box.id}`,
    cancel_url: `${app}/new?box=${box.id}`,
    metadata: { box_id: box.id, customer_id: customer.id },
    subscription_data: {
      metadata: { box_id: box.id, customer_id: customer.id },
      ...(trial
        ? {
            trial_period_days: TRIAL_DAYS,
            trial_settings: { end_behavior: { missing_payment_method: "cancel" } },
          }
        : {}),
    },
  })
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

/** Cancels every live subscription right away (account deletion). */
export async function cancelSubscriptions(ctx: Ctx, customerId: string) {
  const rows = await ctx.db
    .select()
    .from(subscriptions)
    .where(and(eq(subscriptions.customerId, customerId), ne(subscriptions.status, "canceled")))
  for (const sub of rows) {
    if (ctx.cfg.stripe) await stripe(ctx, "DELETE", `/subscriptions/${encodeURIComponent(sub.id)}`)
    await ctx.db
      .update(subscriptions)
      .set({ status: "canceled", statusChangedAt: ctx.now(), updatedAt: ctx.now() })
      .where(eq(subscriptions.id, sub.id))
  }
}

// ---- webhooks ------------------------------------------------------------------------------

export interface StripeEvent {
  id: string
  type: string
  data: { object: Record<string, unknown> }
}

interface StripeSubscription {
  id: string
  customer: string
  status: string
  trial_end?: number | null
  current_period_end?: number | null
  cancel_at_period_end?: boolean
  metadata?: Record<string, string>
  default_payment_method?: string | null
  items?: { data?: { current_period_end?: number }[] }
}

const ms = (seconds: number | null | undefined) => (seconds ? seconds * 1000 : null)

async function customerByStripeId(ctx: Ctx, stripeId: unknown) {
  if (typeof stripeId !== "string") return null
  return (
    (await ctx.db.query.customers.findFirst({ where: eq(customers.stripeCustomerId, stripeId) })) ??
    null
  )
}

async function upsertSubscription(ctx: Ctx, sub: StripeSubscription, deleted: boolean) {
  const customer =
    (await customerByStripeId(ctx, sub.customer)) ??
    (sub.metadata?.customer_id
      ? await ctx.db.query.customers.findFirst({
          where: eq(customers.id, sub.metadata.customer_id),
        })
      : null)
  if (!customer) {
    console.warn("stripe webhook: subscription for unknown customer")
    return
  }
  const now = ctx.now()
  const status = deleted ? "canceled" : mapStatus(sub.status)
  const existing = await ctx.db.query.subscriptions.findFirst({
    where: eq(subscriptions.id, sub.id),
  })
  const values = {
    customerId: customer.id,
    boxId: sub.metadata?.box_id ?? existing?.boxId ?? null,
    status,
    trialEnd: ms(sub.trial_end),
    currentPeriodEnd: ms(sub.current_period_end ?? sub.items?.data?.[0]?.current_period_end),
    cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
    updatedAt: now,
  }
  if (existing) {
    await ctx.db
      .update(subscriptions)
      .set({ ...values, ...(existing.status !== status ? { statusChangedAt: now } : {}) })
      .where(eq(subscriptions.id, sub.id))
  } else {
    await ctx.db.insert(subscriptions).values({ id: sub.id, ...values, statusChangedAt: now })
  }
  if (existing?.status !== status)
    await ctx.audit("billing.status", customer.userId, sub.id, status)
  if (status === "trialing") await recordTrial(ctx, customer, sub)
}

/** One trial per customer and per card: remember the fingerprint, flag a reused card. */
async function recordTrial(ctx: Ctx, customer: CustomerRow, sub: StripeSubscription) {
  if (!customer.trialUsed)
    await ctx.db.update(customers).set({ trialUsed: true }).where(eq(customers.id, customer.id))
  if (customer.cardFingerprint || !sub.default_payment_method || !ctx.cfg.stripe) return
  try {
    const pm = await stripe<{ card?: { fingerprint?: string } }>(
      ctx,
      "GET",
      `/payment_methods/${encodeURIComponent(sub.default_payment_method)}`,
    )
    const fingerprint = pm.card?.fingerprint
    if (!fingerprint) return
    const reused = await ctx.db.query.customers.findFirst({
      where: and(
        eq(customers.cardFingerprint, fingerprint),
        eq(customers.trialUsed, true),
        ne(customers.id, customer.id),
      ),
    })
    await ctx.db
      .update(customers)
      .set({ cardFingerprint: fingerprint, ...(reused ? { abuseFlag: true } : {}) })
      .where(eq(customers.id, customer.id))
    if (reused) await ctx.audit("abuse.trial_card_reused", customer.userId, sub.id)
  } catch {
    console.warn("stripe webhook: could not read the payment method")
  }
}

/** Processes a verified event once. Returns false for a duplicate delivery. */
export async function handleStripeEvent(ctx: Ctx, event: StripeEvent): Promise<boolean> {
  const seen = await ctx.db.query.stripeEvents.findFirst({ where: eq(stripeEvents.id, event.id) })
  if (seen) return false
  const obj = event.data.object
  switch (event.type) {
    case "checkout.session.completed": {
      const customer = await customerByStripeId(ctx, obj.customer)
      const boxId = typeof obj.client_reference_id === "string" ? obj.client_reference_id : null
      if (customer && boxId && typeof obj.subscription === "string") {
        // Status comes from the subscription events; this only links subscription and box.
        const existing = await ctx.db.query.subscriptions.findFirst({
          where: eq(subscriptions.id, obj.subscription),
        })
        const now = ctx.now()
        if (existing) {
          await ctx.db
            .update(subscriptions)
            .set({ boxId, updatedAt: now })
            .where(eq(subscriptions.id, obj.subscription))
        } else {
          await ctx.db.insert(subscriptions).values({
            id: obj.subscription,
            customerId: customer.id,
            boxId,
            status: "incomplete",
            statusChangedAt: now,
            updatedAt: now,
          })
        }
      }
      break
    }
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
      await upsertSubscription(
        ctx,
        obj as unknown as StripeSubscription,
        event.type.endsWith("deleted"),
      )
      break
    case "invoice.payment_failed": {
      const customer = await customerByStripeId(ctx, obj.customer)
      if (customer)
        await ctx.audit("billing.payment_failed", customer.userId, String(obj.subscription ?? ""))
      break
    }
    default:
      break
  }
  await ctx.db
    .insert(stripeEvents)
    .values({ id: event.id, type: event.type, processedAt: ctx.now() })
    .onConflictDoNothing()
  return true
}
