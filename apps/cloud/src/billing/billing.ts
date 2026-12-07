// What the control plane needs from Stripe. `stripeBilling` talks to Stripe, `FakeBilling` keeps
// the same objects in memory for tests and `bun run dev`.
import type Stripe from "stripe"

/** A subscription as the control plane reads it, from a Stripe subscription object. */
export interface SubscriptionInfo {
  id: string
  stripeCustomerId: string
  status: Stripe.Subscription.Status
  trialEnd: Date | null
  currentPeriodEnd: Date | null
  /** Of the default payment method's card; one trial per card (cloud.md §7). */
  cardFingerprint: string | null
}

export interface CheckoutInput {
  stripeCustomerId: string
  /** Our customer id: `client_reference_id` and subscription metadata. */
  customerId: string
  price: string
  /** Null: no trial (the customer had one already). */
  trialDays: number | null
  successUrl: string
  cancelUrl: string
}

export interface Billing {
  createCustomer(o: { email: string; customerId: string }): Promise<string>
  /** Returns the Checkout URL. */
  checkout(o: CheckoutInput): Promise<string>
  /** Returns the Customer Portal URL. */
  portal(o: { stripeCustomerId: string; returnUrl: string }): Promise<string>
  subscription(id: string): Promise<SubscriptionInfo>
  /** Ends a trial now: the first invoice is charged at once. */
  endTrial(subscriptionId: string): Promise<void>
  /** Sets the quantity of the item with `price`, adding the item if missing. */
  setQuantity(subscriptionId: string, price: string, quantity: number): Promise<void>
}

const date = (s: number | null | undefined) => (s ? new Date(s * 1000) : null)
export const idOf = (x: string | { id: string } | null | undefined) =>
  typeof x === "string" ? x : (x?.id ?? null)

export function toInfo(s: Stripe.Subscription): SubscriptionInfo {
  const pm = s.default_payment_method
  const periodEnds = s.items.data.map((i) => i.current_period_end)
  return {
    id: s.id,
    stripeCustomerId: idOf(s.customer) ?? "",
    status: s.status,
    trialEnd: date(s.trial_end),
    currentPeriodEnd: date(periodEnds.length ? Math.max(...periodEnds) : null),
    cardFingerprint: typeof pm === "object" ? (pm?.card?.fingerprint ?? null) : null,
  }
}

/** The subscription an invoice belongs to (API versions since 2025 keep it under `parent`). */
export const invoiceSubscription = (i: Stripe.Invoice) =>
  idOf(i.parent?.subscription_details?.subscription)
