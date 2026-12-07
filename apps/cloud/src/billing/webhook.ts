// POST /api/stripe/webhook: signature check on the raw body, one row per event id in
// stripe_events (a delivery whose event was processed already is acknowledged and skipped), and
// the handlers. Subscription events re-read the subscription from Stripe, so their order and
// repetition do not matter.
import { stripeEvents } from "@workspace/cloud-db"
import { eq } from "drizzle-orm"
import type Stripe from "stripe"
import type { Deps } from "../deps"
import { errorMessage } from "../log"
import { invoiceSubscription } from "./billing"
import { checkoutCompleted, syncSubscription } from "./service"
import { verifyWebhook } from "./stripe"

export const WEBHOOK_PATH = "/api/stripe/webhook"

const refresh = async (d: Deps, subscriptionId: string) =>
  void (await syncSubscription(d, await d.billing.subscription(subscriptionId)))

export async function handleEvent(d: Deps, event: Stripe.Event) {
  switch (event.type) {
    case "checkout.session.completed":
      return checkoutCompleted(d, event.data.object)
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
      return refresh(d, event.data.object.id)
    case "invoice.payment_failed":
    case "invoice.paid": {
      const id = invoiceSubscription(event.data.object)
      if (id) await refresh(d, id)
      return
    }
  }
}

export async function receiveWebhook(
  d: Deps,
  rawBody: string,
  signature: string | undefined,
): Promise<{ status: 200 | 400 | 503; body: Record<string, unknown> }> {
  const secret = d.config.secrets.stripeWebhookSecret
  if (!secret) return { status: 503, body: { error: "webhooks are not configured" } }
  let event: Stripe.Event
  try {
    event = await verifyWebhook(rawBody, signature ?? "", secret)
  } catch (err) {
    d.log.warn("billing.webhook_rejected", { error: errorMessage(err) })
    return { status: 400, body: { error: "invalid signature" } }
  }
  const now = d.clock.now()
  await d.db
    .insert(stripeEvents)
    .values({ id: event.id, type: event.type, createdAt: now })
    .onConflictDoNothing()
  const [row] = await d.db.select().from(stripeEvents).where(eq(stripeEvents.id, event.id))
  if (row?.processedAt) return { status: 200, body: { received: true, duplicate: true } }
  // A failure answers 500 and Stripe delivers again; every handler is idempotent.
  await handleEvent(d, event)
  await d.db
    .update(stripeEvents)
    .set({ processedAt: d.clock.now() })
    .where(eq(stripeEvents.id, event.id))
  d.log.info("billing.event", { type: event.type, event_id: event.id })
  return { status: 200, body: { received: true } }
}
