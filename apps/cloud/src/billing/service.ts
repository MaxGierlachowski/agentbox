import type {
  Billing,
  BillingHistory,
  BoxSize,
  Location,
  SubscriptionStatus,
} from "@workspace/cloud-contract"
import { SIZES, TRIAL_DAYS } from "@workspace/cloud-contract"
import { boxes, customers, stripeEvents, subscriptions, users } from "@workspace/cloud-db"
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, ne } from "drizzle-orm"
import type { CustomerRow, UserRow } from "../auth/session"
import {
  LIVE_STATUSES,
  ownedBox,
  subscriptionForBox,
  trialAvailable,
  UserError,
  unpaidBox,
} from "../boxes/service"
import { type BoxRow, entitlement, type SubscriptionRow } from "../boxes/state"
import type { Ctx } from "../ctx"
import { sendMail } from "../lib/mail"
import { StripeError, stripe, stripeList } from "./stripe"
import { discounted, findVoucher, type StripeCoupon, VOUCHER_REFUSED } from "./voucher"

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

interface StripeInvoice {
  id: string
  number: string | null
  created: number
  total: number
  status: BillingHistory["invoices"][number]["status"]
  hosted_invoice_url: string | null
  parent?: { subscription_details?: { subscription?: string } | null } | null
}

interface StripeCard {
  brand: string
  last4: string
  exp_month: number
  exp_year: number
}

export async function getHistory(ctx: Ctx, customer: CustomerRow): Promise<BillingHistory> {
  if (!ctx.cfg.stripe || !customer.stripeCustomerId)
    return { paidCents: 0, invoices: [], cards: [] }
  const of = `customer=${encodeURIComponent(customer.stripeCustomerId)}`
  const [charges, invoices, live, known] = await Promise.all([
    stripeList<{ id: string; amount_captured: number; amount_refunded: number }>(
      ctx,
      `/charges?${of}`,
    ),
    stripeList<StripeInvoice>(ctx, `/invoices?${of}`),
    stripeList<{ id: string; default_payment_method: { card?: StripeCard } | null }>(
      ctx,
      `/subscriptions?${of}&expand[]=data.default_payment_method`,
    ),
    ctx.db
      .select({ id: subscriptions.id, boxId: subscriptions.boxId, box: boxes.name })
      .from(subscriptions)
      .leftJoin(boxes, eq(boxes.id, subscriptions.boxId))
      .where(eq(subscriptions.customerId, customer.id)),
  ])
  const bySubscription = new Map(known.map((s) => [s.id, s]))
  return {
    paidCents: charges.reduce((sum, c) => sum + c.amount_captured - c.amount_refunded, 0),
    invoices: invoices
      .filter((i) => i.total > 0 && VISIBLE_INVOICES.includes(i.status))
      .map((i) => ({
        id: i.id,
        number: i.number,
        createdAt: new Date(i.created * 1000).toISOString(),
        box: bySubscription.get(i.parent?.subscription_details?.subscription ?? "")?.box ?? null,
        totalCents: i.total,
        status: i.status,
        url: i.hosted_invoice_url,
      })),
    cards: live.flatMap(({ id, default_payment_method: method }) => {
      const boxId = bySubscription.get(id)?.boxId
      const card = method?.card
      if (!boxId || !card) return []
      const { brand, last4, exp_month: expMonth, exp_year: expYear } = card
      return [{ boxId, brand, last4, expMonth, expYear }]
    }),
  }
}

/** Not the drafts: Stripe still changes them. */
const VISIBLE_INVOICES = ["open", "paid", "uncollectible", "void"]

/** Invoices go to the owner of the team, whoever orders. */
async function ensureStripeCustomer(ctx: Ctx, customer: CustomerRow) {
  if (customer.stripeCustomerId) return customer.stripeCustomerId
  const owner = await ctx.db.query.users.findFirst({ where: eq(users.id, customer.userId) })
  if (!owner) throw new Error("owner row missing")
  const created = await stripe<{ id: string }>(
    ctx,
    "POST",
    "/customers",
    { email: owner.email, name: owner.name, metadata: { customer_id: customer.id } },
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
 * its subscription is applied right away instead of waiting for the webhook. With `refund` (the box
 * is being deleted) that subscription is paid back and ended instead.
 */
export async function closeCheckout(ctx: Ctx, box: BoxRow, { refund = false } = {}) {
  if (!box.checkoutSessionId || !ctx.cfg.stripe) return
  const path = `/checkout/sessions/${encodeURIComponent(box.checkoutSessionId)}`
  try {
    await stripe(ctx, "POST", `${path}/expire`)
  } catch (err) {
    // 400: no longer open. 404: made with other keys.
    if (!(err instanceof StripeError) || ![400, 404].includes(err.status)) throw err
    if (err.status === 400) await settleCheckout(ctx, box, { refund })
  }
  await forgetCheckout(ctx, box)
}

const forgetCheckout = (ctx: Ctx, box: BoxRow) =>
  ctx.db
    .update(boxes)
    .set({ checkoutSessionId: null })
    .where(and(eq(boxes.id, box.id), eq(boxes.checkoutSessionId, box.checkoutSessionId ?? "")))

/** Asks Stripe how the checkout of a box went and applies its subscription. No webhook needed. */
export async function settleCheckout(ctx: Ctx, box: BoxRow, { refund = false } = {}) {
  if (!box.checkoutSessionId || !ctx.cfg.stripe) return
  let session: { status?: string; subscription?: string | null }
  try {
    session = await stripe(
      ctx,
      "GET",
      `/checkout/sessions/${encodeURIComponent(box.checkoutSessionId)}`,
    )
  } catch (err) {
    if (!isGone(err)) throw err
    session = { status: "expired" }
  }
  if (session.subscription) {
    if (refund) await refundIfNew(ctx, session.subscription)
    await syncSubscription(ctx, session.subscription)
  }
  if (session.subscription || session.status === "expired") await forgetCheckout(ctx, box)
}

/** Pays back and ends a subscription we had not heard of yet: nobody got anything for it. */
async function refundIfNew(ctx: Ctx, id: string) {
  const known = await ctx.db.query.subscriptions.findFirst({ where: eq(subscriptions.id, id) })
  if (known) return
  const sub = await readSubscription(ctx, id)
  if (!sub) return
  await refundPayments(ctx, sub)
  await cancelInStripe(ctx, id)
}

const SETTLE_AFTER_MS = 2 * 60_000

/** Finds paid checkouts whose webhook never came (janitor). */
export async function settleCheckouts(ctx: Ctx) {
  const open = await ctx.db
    .select()
    .from(boxes)
    .where(
      and(isNotNull(boxes.checkoutSessionId), lt(boxes.updatedAt, ctx.now() - SETTLE_AFTER_MS)),
    )
    .limit(50)
  for (const box of open)
    await settleCheckout(ctx, box).catch(() => console.warn("checkout not settled", box.id))
}

/** Before an unpaid box changes: its checkout may have been paid a moment ago. */
export async function closeOpenOrder(ctx: Ctx, customer: CustomerRow) {
  const box = await unpaidBox(ctx, customer.id)
  if (box) await closeCheckout(ctx, box)
}

/** Other boxes without a server that will need one on the same backend: paid, or being paid for right now. */
async function promisedPlaces(ctx: Ctx, target: BoxRow) {
  const waiting = await ctx.db
    .select()
    .from(boxes)
    .where(
      and(
        ne(boxes.id, target.id),
        ne(boxes.desiredState, "deleted"),
        isNull(boxes.deletedAt),
        isNull(boxes.providerServerId),
      ),
    )
  let promised = 0
  for (const box of waiting) {
    if (ctx.backendOf(box) !== ctx.backendOf(target)) continue
    const paid = async () => entitlement(await subscriptionForBox(ctx, box.id), ctx.now()) === "run"
    if (box.checkoutSessionId || (await paid())) promised++
  }
  return promised
}

/** Nobody pays for a box that cannot be built. */
async function requireCapacity(ctx: Ctx, box: BoxRow) {
  let free: number
  try {
    free = await ctx.providerOf(box).freePlaces(box.size as BoxSize, box.location as Location)
  } catch (err) {
    console.error("capacity check failed", String(err).slice(0, 200))
    throw new UserError(
      "PRECONDITION_FAILED",
      "We cannot reach our servers right now. Nothing was charged. Please try again in a few minutes.",
    )
  }
  if (free <= 0 || (await promisedPlaces(ctx, box)) >= free)
    throw new UserError(
      "PRECONDITION_FAILED",
      "We have no free servers right now. Nothing was charged.",
    )
}

/** An abandoned checkout holds a server. Stripe's minimum is 30 minutes, plus one for the way there. */
const CHECKOUT_TTL_SECONDS = 31 * 60

/** Stripe Checkout for one box: a new one, or one whose subscription ended (reactivation). */
export async function createCheckout(
  ctx: Ctx,
  user: UserRow,
  customer: CustomerRow,
  boxId: string,
  voucherCode?: string,
) {
  if (!ctx.cfg.stripe)
    throw new UserError("PRECONDITION_FAILED", "Billing is not configured yet. Try again later.")
  const box = await ownedBox(ctx, customer.id, boxId)
  // Live money for a simulated box would be a scam.
  if (ctx.backendOf(box) === "fake" && /^(sk|rk)_live_/.test(ctx.cfg.stripe.secretKey))
    throw new UserError("PRECONDITION_FAILED", "Boxes are not for sale yet. Try again later.")
  if (box.desiredState === "deleted") throw new UserError("CONFLICT", "This box is being deleted.")
  await closeCheckout(ctx, box)
  const status = (await subscriptionForBox(ctx, box.id))?.status
  if (status === "trialing" || status === "active")
    throw new UserError("CONFLICT", "This box already has a subscription.")
  // An unpaid one is over: the new subscription replaces it (endReplaced).
  if (status === "past_due")
    throw new UserError("CONFLICT", "The last payment failed. Update your card in Billing.")

  if (!box.providerServerId) await requireCapacity(ctx, box)

  // closeCheckout may just have applied the first trial of this customer.
  const current = await ctx.db.query.customers.findFirst({ where: eq(customers.id, customer.id) })
  const voucher = voucherCode ? await findVoucher(ctx, current ?? customer, voucherCode) : null
  // Not both: the empty invoice of a trial would use up a voucher for one month.
  const trial = !voucher && (await trialAvailable(ctx, current ?? customer))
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

  const stripeCustomer = await ensureStripeCustomer(ctx, customer)
  const app = ctx.cfg.appUrl
  const isNew = box.state === "requested"
  const session = await stripe<{ id: string; url: string }>(ctx, "POST", "/checkout/sessions", {
    mode: "subscription",
    customer: stripeCustomer,
    client_reference_id: box.id,
    expires_at: Math.floor(ctx.now() / 1000) + CHECKOUT_TTL_SECONDS,
    line_items: [{ price: ctx.cfg.stripe.price, quantity: 1 }],
    // A card is only pointless when nothing will ever be charged.
    payment_method_collection:
      voucher?.duration === "forever" && voucher.todayCents === 0 ? "if_required" : "always",
    ...(voucher ? { discounts: [{ promotion_code: voucher.promotionCode }] } : {}),
    // Only cards (with Apple Pay and Google Pay): "one trial per card" needs the card's fingerprint.
    payment_method_types: ["card"],
    wallet_options: { link: { display: "never" } },
    // Offers the card of the last box. Stripe marks cards of subscriptions as "limited" and hides them.
    saved_payment_method_options: { allow_redisplay_filters: ["always", "limited"] },
    // Stripe fills in the id; as an encoded parameter it would not recognize the placeholder.
    success_url: `${returnUrl(ctx, { team: customer.id, box: box.id })}&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: isNew
      ? `${app}/new?${new URLSearchParams({ box: box.id, ...(voucher ? { voucher: voucher.code } : {}) })}`
      : `${app}/boxes`,
    ...(ctx.cfg.stripe.tax
      ? {
          automatic_tax: { enabled: true },
          tax_id_collection: { enabled: true },
          billing_address_collection: "required",
          // The customer exists already: Stripe saves what they enter only when told to.
          customer_update: { address: "auto", name: "auto" },
        }
      : {}),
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
  }).catch((err) => {
    // Stripe checks the limits of a code, for example "first order only".
    if (voucher && err instanceof StripeError && err.status === 400)
      throw new UserError("BAD_REQUEST", VOUCHER_REFUSED)
    throw err
  })
  await ctx.db
    .update(boxes)
    .set({ checkoutSessionId: session.id, desiredState: "running", updatedAt: ctx.now() })
    .where(and(eq(boxes.id, box.id), ne(boxes.desiredState, "deleted")))
  if (!box.providerServerId) {
    // Two customers may have seen the last place at once. Now each counts the checkout of the other.
    try {
      await requireCapacity(ctx, box)
    } catch (err) {
      await closeCheckout(ctx, { ...box, checkoutSessionId: session.id })
      throw err
    }
  }
  await ctx.audit(
    "billing.checkout",
    user.id,
    box.id,
    voucher ? "voucher" : trial ? "trial" : "no-trial",
  )
  return { url: session.url }
}

/** Where Stripe sends the customer back: `GET /api/billing/return` catches up, then shows the page. */
const returnUrl = (ctx: Ctx, params: Record<string, string>) =>
  `${ctx.cfg.appUrl}/api/billing/return?${new URLSearchParams(params)}`

export interface PortalInput {
  boxId?: string
  flow?: "cancel" | "payment_method"
}

/** Stripe's customer portal, or straight to one task in it. */
export async function createPortal(ctx: Ctx, customer: CustomerRow, input: PortalInput = {}) {
  if (!ctx.cfg.stripe)
    throw new UserError("PRECONDITION_FAILED", "Billing is not configured yet. Try again later.")
  if (!customer.stripeCustomerId)
    throw new UserError(
      "PRECONDITION_FAILED",
      "You have no billing account yet. Start a box first.",
    )
  const flow = await portalFlow(ctx, customer, input)
  // In the whole portal the card can change too. It has no "done", so compare on the way back.
  const back = flow
    ? `${ctx.cfg.appUrl}/billing`
    : returnUrl(ctx, {
        team: customer.id,
        flow: "portal",
        card: (await defaultCard(ctx, customer)) ?? "",
      })
  const session = await stripe<{ url: string }>(ctx, "POST", "/billing_portal/sessions", {
    customer: customer.stripeCustomerId,
    return_url: back,
    flow_data: flow,
  })
  return { url: session.url }
}

async function portalFlow(ctx: Ctx, customer: CustomerRow, { boxId, flow }: PortalInput) {
  const box = boxId ? await ownedBox(ctx, customer.id, boxId) : null
  if (!flow) return undefined
  const params: Record<string, string> = { team: customer.id, flow }
  if (box) params.box = box.id
  const done = {
    after_completion: { type: "redirect", redirect: { return_url: returnUrl(ctx, params) } },
  }
  if (flow === "payment_method") return { type: "payment_method_update", ...done }

  if (!box) throw new UserError("BAD_REQUEST", "Choose the box whose subscription you want to end.")
  const sub = await subscriptionForBox(ctx, box.id)
  if (!sub || !LIVE_STATUSES.includes(sub.status))
    throw new UserError("CONFLICT", "This box has no running subscription.")
  // Already canceled: Stripe refuses to do it twice, so show the whole portal.
  if (sub.cancelAtPeriodEnd) return undefined
  return { type: "subscription_cancel", subscription_cancel: { subscription: sub.id }, ...done }
}

/**
 * Back from Stripe: applies what the customer just did there, since webhooks can be late or lost.
 * Returns the page of the panel to show.
 */
export async function returnFromStripe(
  ctx: Ctx,
  customer: CustomerRow,
  { box: boxId, session_id: sessionId, flow, card: cardBefore }: Record<string, string>,
) {
  const box = boxId ? await ownedBox(ctx, customer.id, boxId) : null
  const catchUp = async () => {
    if (flow === "payment_method") await applyNewCard(ctx, customer, { boxId: box?.id })
    if (flow === "portal") await applyNewCard(ctx, customer, { cardBefore })
    if (flow === "cancel" && box) {
      const sub = await subscriptionForBox(ctx, box.id)
      if (sub) await syncSubscription(ctx, sub.id)
    }
    // The box knows its own checkout, so an id from somewhere else changes nothing.
    if (box && sessionId && sessionId === box.checkoutSessionId) await settleCheckout(ctx, box)
  }
  await catchUp().catch((err) => console.warn("return from stripe", String(err).slice(0, 200)))
  if (!box || !sessionId) return "/billing"
  if (box.readyAt) return "/boxes"
  return `/boxes/provisioning?${new URLSearchParams({ id: box.id, session_id: sessionId })}`
}

/** The card the customer chose in the portal. */
async function defaultCard(ctx: Ctx, customer: CustomerRow) {
  if (!customer.stripeCustomerId) return null
  const { invoice_settings } = await stripe<{
    invoice_settings?: { default_payment_method?: string | null }
  }>(ctx, "GET", `/customers/${encodeURIComponent(customer.stripeCustomerId)}`)
  return invoice_settings?.default_payment_method ?? null
}

/**
 * The portal only sets the customer's default card, but Checkout stored a card on the subscription
 * and that one wins: without this the old card would be charged again. Then pays what is overdue.
 */
async function applyNewCard(
  ctx: Ctx,
  customer: CustomerRow,
  { boxId, cardBefore }: { boxId?: string; cardBefore?: string },
) {
  const card = await defaultCard(ctx, customer)
  if (!card || card === cardBefore) return
  const live = await ctx.db
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(
      and(
        eq(subscriptions.customerId, customer.id),
        inArray(subscriptions.status, [...LIVE_STATUSES, "unpaid"]),
        boxId ? eq(subscriptions.boxId, boxId) : undefined,
      ),
    )
  for (const { id } of live) {
    await stripe(ctx, "POST", `/subscriptions/${encodeURIComponent(id)}`, {
      default_payment_method: card,
    })
    await syncSubscription(ctx, id)
    await payOverdue(ctx, id, card)
  }
}

/** Stripe may try the new card days later, or never (unpaid): charge it now. */
async function payOverdue(ctx: Ctx, id: string, card: string) {
  const sub = await ctx.db.query.subscriptions.findFirst({ where: eq(subscriptions.id, id) })
  if (!sub || !["past_due", "unpaid"].includes(sub.status)) return
  try {
    const { data } = await stripe<{ data: { id: string }[] }>(
      ctx,
      "GET",
      `/invoices?subscription=${encodeURIComponent(id)}&status=open&limit=1`,
    )
    const [invoice] = data
    if (!invoice) return
    await stripe(ctx, "POST", `/invoices/${encodeURIComponent(invoice.id)}/pay`, {
      payment_method: card,
    })
  } catch (err) {
    // Declined: the box still says that the payment failed. The other boxes get their turn.
    console.warn("overdue invoice not paid", id, String(err).slice(0, 200))
  }
  await syncSubscription(ctx, id)
}

/** Takes back a cancellation while the subscription still runs. */
export async function keepSubscription(ctx: Ctx, customer: CustomerRow, boxId: string) {
  if (!ctx.cfg.stripe)
    throw new UserError("PRECONDITION_FAILED", "Billing is not configured yet. Try again later.")
  const box = await ownedBox(ctx, customer.id, boxId)
  const running = async () => {
    const sub = await subscriptionForBox(ctx, box.id)
    if (!sub || !LIVE_STATUSES.includes(sub.status))
      throw new UserError("CONFLICT", "This box has no running subscription.")
    return sub
  }
  const { id } = await running()
  const sub = await readSubscription(ctx, id)
  // Stripe takes only one of the two at a time.
  const change = sub?.cancel_at_period_end
    ? { cancel_at_period_end: false }
    : sub?.cancel_at
      ? { cancel_at: "" }
      : null
  if (change && sub?.status !== "canceled")
    await stripe(ctx, "POST", `/subscriptions/${encodeURIComponent(id)}`, change)
  await syncSubscription(ctx, id)
  // It may have ended a moment ago.
  await running()
  await ctx.audit("billing.kept", customer.userId, id)
  return box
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
  items?: { data?: { current_period_end?: number; price?: { unit_amount?: number | null } }[] }
  /** Only the ones still to come: a voucher for one month is gone after the first invoice. */
  discounts?: { end?: number | null; source: { coupon: StripeCoupon } }[]
}

const periodEnd = (sub: StripeSubscription) =>
  sub.current_period_end ?? sub.items?.data?.[0]?.current_period_end

/** null: the normal price. */
function nextChargeCents(sub: StripeSubscription) {
  const price = sub.items?.data?.[0]?.price?.unit_amount
  const next = periodEnd(sub) ?? 0
  const valid = (sub.discounts ?? []).filter((d) => !d.end || d.end > next)
  if (!price || valid.length === 0) return null
  return valid.reduce((cents, d) => discounted(cents, d.source.coupon), price)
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
  const sub = await readSubscription(ctx, id)
  if (sub) await applySubscription(ctx, sub)
  else await markCanceled(ctx, id)
}

/** null when Stripe does not have it (any more). */
async function readSubscription(ctx: Ctx, id: string): Promise<StripeSubscription | null> {
  try {
    return await stripe(
      ctx,
      "GET",
      `/subscriptions/${encodeURIComponent(id)}?expand[]=discounts.source.coupon`,
    )
  } catch (err) {
    if (!isGone(err)) throw err
    return null
  }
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
    currentPeriodEnd: ms(periodEnd(sub)),
    nextChargeCents: nextChargeCents(sub),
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
  if (boxId && LIVE_STATUSES.includes(status)) await endReplaced(ctx, boxId)
}

/** A box is paid again: its old, unpaid subscription must not come back to life next to the new one. */
async function endReplaced(ctx: Ctx, boxId: string) {
  const old = await ctx.db
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(and(eq(subscriptions.boxId, boxId), eq(subscriptions.status, "unpaid")))
  for (const { id } of old) {
    await cancelInStripe(ctx, id)
    await markCanceled(ctx, id)
  }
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
    const price =
      sub.nextChargeCents === null
        ? SIZES[box.size as keyof typeof SIZES].priceEur
        : sub.nextChargeCents / 100
    const sent = await sendMail(ctx, sub.customerId, `trial-${sub.id}`, {
      subject: `Your trial of ${box.name} ends on ${date}`,
      text: [
        `Your free trial ends on ${date}. After that the box costs €${price} per month, charged to your card.`,
        "Nothing to do if you want to keep it. You can cancel before then in the billing.",
      ],
      button: { label: "Open billing", url: `${ctx.cfg.appUrl}/billing` },
    })
    // The next janitor run tries again.
    if (!sent)
      await ctx.db
        .update(subscriptions)
        .set({ remindedAt: null })
        .where(eq(subscriptions.id, sub.id))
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
    ],
    button: { label: "Update your card", url: `${ctx.cfg.appUrl}/billing` },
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
