// Stripe objects and events in the shapes the API sends (API version of the pinned SDK), trimmed
// to the fields a reader would look for. The fake billing builds its subscriptions with these, and
// the webhook tests sign events made from them.
import type Stripe from "stripe"

export interface SubscriptionFixture {
  id: string
  customer: string
  customerId: string
  status: Stripe.Subscription.Status
  price: string
  quantity: number
  created: number
  trialEnd: number | null
  periodEnd: number
  fingerprint: string | null
}

export function subscriptionObject(s: SubscriptionFixture): Stripe.Subscription {
  const card = s.fingerprint
    ? {
        id: `pm_${s.id.slice(4)}`,
        object: "payment_method",
        type: "card",
        customer: s.customer,
        card: {
          brand: "visa",
          country: "DE",
          exp_month: 12,
          exp_year: 2030,
          fingerprint: s.fingerprint,
          funding: "credit",
          last4: "4242",
        },
        created: s.created,
        livemode: false,
      }
    : null
  return {
    id: s.id,
    object: "subscription",
    billing_cycle_anchor: s.trialEnd ?? s.created,
    cancel_at: null,
    cancel_at_period_end: false,
    canceled_at: s.status === "canceled" ? s.periodEnd : null,
    collection_method: "charge_automatically",
    created: s.created,
    currency: "eur",
    customer: s.customer,
    default_payment_method: card,
    ended_at: s.status === "canceled" ? s.periodEnd : null,
    items: {
      object: "list",
      data: [
        {
          id: `si_${s.id.slice(4)}`,
          object: "subscription_item",
          created: s.created,
          current_period_start: s.created,
          current_period_end: s.periodEnd,
          metadata: {},
          price: {
            id: s.price,
            object: "price",
            active: true,
            currency: "eur",
            product: "prod_box_standard",
            recurring: { interval: "month", interval_count: 1, usage_type: "licensed" },
            type: "recurring",
            unit_amount: 2900,
          },
          quantity: s.quantity,
          subscription: s.id,
        },
      ],
      has_more: false,
      url: `/v1/subscription_items?subscription=${s.id}`,
    },
    latest_invoice: `in_${s.id.slice(4)}`,
    livemode: false,
    metadata: { customer_id: s.customerId },
    pending_setup_intent: null,
    start_date: s.created,
    status: s.status,
    trial_end: s.trialEnd,
    trial_settings: { end_behavior: { missing_payment_method: "cancel" } },
    trial_start: s.trialEnd ? s.created : null,
  } as unknown as Stripe.Subscription
}

export function checkoutSessionObject(o: {
  id: string
  customer: string
  subscription: string
  clientReferenceId: string
  created: number
}): Stripe.Checkout.Session {
  return {
    id: o.id,
    object: "checkout.session",
    amount_subtotal: 0,
    amount_total: 0,
    cancel_url: "https://app.example.test/?checkout=canceled",
    client_reference_id: o.clientReferenceId,
    created: o.created,
    currency: "eur",
    customer: o.customer,
    customer_details: { email: "ada@example.org", name: null },
    expires_at: o.created + 86_400,
    invoice: null,
    livemode: false,
    metadata: {},
    mode: "subscription",
    payment_intent: null,
    payment_method_collection: "always",
    payment_status: "no_payment_required",
    setup_intent: null,
    status: "complete",
    subscription: o.subscription,
    success_url: "https://app.example.test/?checkout=success",
    ui_mode: "hosted",
    url: null,
  } as unknown as Stripe.Checkout.Session
}

export function invoiceObject(o: {
  id: string
  customer: string
  subscription: string
  status: "paid" | "open"
  created: number
}): Stripe.Invoice {
  return {
    id: o.id,
    object: "invoice",
    amount_due: 2900,
    amount_paid: o.status === "paid" ? 2900 : 0,
    amount_remaining: o.status === "paid" ? 0 : 2900,
    attempt_count: o.status === "paid" ? 1 : 2,
    billing_reason: "subscription_cycle",
    collection_method: "charge_automatically",
    created: o.created,
    currency: "eur",
    customer: o.customer,
    livemode: false,
    parent: {
      type: "subscription_details",
      quote_details: null,
      subscription_details: { metadata: {}, subscription: o.subscription },
    },
    status: o.status,
    total: 2900,
  } as unknown as Stripe.Invoice
}

/** A webhook event wrapping `object`, as `POST /api/stripe/webhook` receives it. */
export function eventOf<T extends Stripe.Event["type"]>(
  type: T,
  object: Extract<Stripe.Event, { type: T }>["data"]["object"],
  o: { id: string; created: number },
): Extract<Stripe.Event, { type: T }> {
  return {
    id: o.id,
    object: "event",
    api_version: "2026-11-18.endive",
    created: o.created,
    data: { object },
    livemode: false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    type,
  } as unknown as Extract<Stripe.Event, { type: T }>
}
