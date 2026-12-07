// Billing on the Stripe API. The SDK pins the API version, so the object shapes match its types.
import Stripe from "stripe"
import { type Billing, toInfo } from "./billing"

export function stripeBilling(secretKey: string): Billing {
  const stripe = new Stripe(secretKey, {
    httpClient: Stripe.createFetchHttpClient(),
    maxNetworkRetries: 2,
  })
  return {
    async createCustomer({ email, customerId }) {
      const c = await stripe.customers.create(
        { email, metadata: { customer_id: customerId } },
        { idempotencyKey: `customer-${customerId}` },
      )
      return c.id
    },

    async checkout(o) {
      const session = await stripe.checkout.sessions.create({
        mode: "subscription",
        customer: o.stripeCustomerId,
        client_reference_id: o.customerId,
        line_items: [{ price: o.price, quantity: 1 }],
        // Card only: the trial is bound to the card's fingerprint, and the card is required
        // even during the trial.
        allowed_payment_method_types: ["card"],
        payment_method_collection: "always",
        subscription_data: {
          metadata: { customer_id: o.customerId },
          ...(o.trialDays
            ? {
                trial_period_days: o.trialDays,
                trial_settings: { end_behavior: { missing_payment_method: "cancel" } },
              }
            : {}),
        },
        success_url: o.successUrl,
        cancel_url: o.cancelUrl,
      })
      if (!session.url) throw new Error("Stripe returned no Checkout URL")
      return session.url
    },

    async portal({ stripeCustomerId, returnUrl }) {
      const s = await stripe.billingPortal.sessions.create({
        customer: stripeCustomerId,
        return_url: returnUrl,
      })
      return s.url
    },

    async subscription(id) {
      return toInfo(await stripe.subscriptions.retrieve(id, { expand: ["default_payment_method"] }))
    },

    async endTrial(id) {
      await stripe.subscriptions.update(id, { trial_end: "now", proration_behavior: "none" })
    },

    async setQuantity(id, price, quantity) {
      const sub = await stripe.subscriptions.retrieve(id)
      const item = sub.items.data.find((i) => i.price.id === price)
      if (item?.quantity === quantity || (!item && quantity === 0)) return
      if (item) await stripe.subscriptionItems.update(item.id, { quantity })
      else await stripe.subscriptionItems.create({ subscription: id, price, quantity })
    },
  }
}

/** Checks the `Stripe-Signature` header against the raw body; throws when it does not match. */
export function verifyWebhook(rawBody: string, signature: string, secret: string) {
  return Stripe.webhooks.constructEventAsync(rawBody, signature, secret)
}
