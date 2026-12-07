// In-memory Stripe for tests and `bun run dev`: customers, Checkout sessions and subscriptions in
// the API's shapes. `completeCheckout` and `setStatus` do what Stripe does on its side; the caller
// then delivers the matching webhook events.
import type Stripe from "stripe"
import { type Clock, seconds } from "../runtime"
import { type Billing, type CheckoutInput, toInfo } from "./billing"
import { checkoutSessionObject, subscriptionObject } from "./fixtures"

const DAY_S = 86_400

export class FakeBilling implements Billing {
  readonly customers = new Map<string, { email: string; customerId: string }>()
  readonly sessions = new Map<string, CheckoutInput>()
  readonly subscriptions = new Map<string, Stripe.Subscription>()
  readonly trialsEnded: string[] = []
  private n = 0

  constructor(
    private readonly clock: Clock,
    private readonly checkoutUrl = (id: string) => `https://checkout.stripe.test/${id}`,
  ) {}

  async createCustomer(o: { email: string; customerId: string }) {
    const id = `cus_fake${++this.n}`
    this.customers.set(id, o)
    return id
  }

  async checkout(o: CheckoutInput) {
    const id = `cs_fake${++this.n}`
    this.sessions.set(id, o)
    return this.checkoutUrl(id)
  }

  async portal(o: { stripeCustomerId: string; returnUrl: string }) {
    return `https://billing.stripe.test/session/${o.stripeCustomerId}`
  }

  async subscription(id: string) {
    return toInfo(this.get(id))
  }

  async endTrial(id: string) {
    const now = seconds(this.clock.now())
    Object.assign(this.get(id), { status: "active", trial_end: now })
    this.trialsEnded.push(id)
  }

  async setQuantity(id: string, price: string, quantity: number) {
    const item = this.get(id).items.data.find((i) => i.price.id === price)
    if (!item) throw new Error(`fake billing: no item with ${price}`)
    item.quantity = quantity
  }

  quantity(id: string) {
    return this.get(id).items.data[0]?.quantity
  }

  /** The customer paid on the Checkout page with a card of this fingerprint. */
  completeCheckout(sessionId: string, fingerprint: string | null = "fp_card_1") {
    const s = this.sessions.get(sessionId)
    if (!s) throw new Error(`fake billing: no session ${sessionId}`)
    const now = seconds(this.clock.now())
    const trialEnd = s.trialDays ? now + s.trialDays * DAY_S : null
    const subscription = subscriptionObject({
      id: `sub_fake${++this.n}`,
      customer: s.stripeCustomerId,
      customerId: s.customerId,
      status: trialEnd ? "trialing" : "active",
      price: s.price,
      quantity: 1,
      created: now,
      trialEnd,
      periodEnd: trialEnd ?? now + 30 * DAY_S,
      fingerprint,
    })
    this.subscriptions.set(subscription.id, subscription)
    const session = checkoutSessionObject({
      id: sessionId,
      customer: s.stripeCustomerId,
      subscription: subscription.id,
      clientReferenceId: s.customerId,
      created: now,
    })
    return { session, subscription }
  }

  /** Stripe moved the subscription (failed or recovered payment, cancellation). */
  setStatus(id: string, status: Stripe.Subscription.Status) {
    return Object.assign(this.get(id), { status })
  }

  private get(id: string) {
    const s = this.subscriptions.get(id)
    if (!s) throw new Error(`fake billing: no subscription ${id}`)
    return s
  }
}
