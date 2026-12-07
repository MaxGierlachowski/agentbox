// Billing: Checkout with trial, signed webhooks (real Stripe signatures, fixtures in the API's
// shapes), subscription state driving boxes, trial abuse rules and the quantity.
import { afterEach, describe, expect, test } from "bun:test"
import {
  boxes,
  customers,
  stripeEvents,
  subscriptions,
  trialClaims,
  users,
} from "@workspace/cloud-db"
import { eq } from "drizzle-orm"
import { callbackToken } from "../boxes/provision"
import { APP_URL, PRICE, setup } from "../testing"
import { ensureJanitor } from "../worker"
import { toInfo } from "./billing"
import { eventOf, invoiceObject, subscriptionObject } from "./fixtures"
import { GRACE_MS, RETAIN_MS, statusFrom } from "./service"

type T = Awaited<ReturnType<typeof setup>>
let t: T
afterEach(() => t?.close())

const DAY = 86_400_000
let n = 0
const created = () => Math.floor(t.clock.now().getTime() / 1000)
const evt = () => ({ id: `evt_${++n}`, created: created() })

/** Checkout → the customer pays on Stripe → Stripe sends checkout.session.completed. */
async function checkout(email: string, o: { card?: string | null; githubId?: string } = {}) {
  const { user, rpc } = await t.client(email, { subscription: null })
  if (o.githubId)
    await t.db.update(users).set({ githubId: o.githubId }).where(eq(users.id, user.id))
  const { url } = await rpc.billing.checkout({})
  const sessionId = url.split("/").at(-1) ?? ""
  const { session, subscription } = t.billing.completeCheckout(sessionId, o.card ?? "fp_card_1")
  const res = await t.webhook(eventOf("checkout.session.completed", session, evt()))
  expect(res.status).toBe(200)
  return { user, rpc, session, subscription, input: t.billing.sessions.get(sessionId) }
}

const sub = async (stripeId: string) =>
  (
    await t.db.select().from(subscriptions).where(eq(subscriptions.stripeSubscriptionId, stripeId))
  )[0]
const boxRow = async (id: string) => (await t.db.select().from(boxes).where(eq(boxes.id, id)))[0]

/** A box brought to ready by the worker and a fake callback. */
async function readyBox(rpc: Awaited<ReturnType<T["client"]>>["rpc"], name = "dev") {
  const box = await rpc.boxes.create({ name })
  await t.until(async () => (await boxRow(box.id))?.state === "converging")
  const res = await t.api.request("/api/box/callback", {
    method: "POST",
    headers: {
      authorization: `Bearer ${callbackToken(box.id, "callback-secret")}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      box_id: box.id,
      version: "0.1.0",
      healthy: true,
      onboarding_complete: true,
      endpoint_id: "e",
    }),
  })
  expect(res.status).toBe(200)
  return box
}

/** Stripe changed the subscription; it tells us with this event type. */
async function stripeMoves(
  subscriptionId: string,
  status: Parameters<T["billing"]["setStatus"]>[1],
  type:
    | "customer.subscription.updated"
    | "customer.subscription.deleted" = "customer.subscription.updated",
) {
  const s = t.billing.setStatus(subscriptionId, status)
  expect((await t.webhook(eventOf(type, s, evt()))).status).toBe(200)
}

describe("checkout and webhooks", () => {
  test("Checkout with a 7 day trial; the webhook starts it", async () => {
    t = await setup()
    const { rpc, user, subscription, input } = await checkout("ada@example.org")
    expect(input).toMatchObject({
      price: PRICE,
      trialDays: 7,
      successUrl: `${APP_URL}/?checkout=success`,
    })
    const [customer] = await t.db.select().from(customers).where(eq(customers.userId, user.id))
    expect(input?.customerId).toBe(customer?.id ?? "")
    expect(customer).toMatchObject({ trialUsed: true, cardFingerprint: "fp_card_1" })
    expect(t.billing.customers.get(customer?.stripeCustomerId ?? "")).toMatchObject({
      email: "ada@example.org",
    })
    expect(await t.db.select().from(trialClaims)).toHaveLength(2)

    expect(await rpc.billing.status()).toEqual({
      subscription: "trialing",
      trialEndsAt: new Date(t.clock.now().getTime() + 7 * DAY).toISOString(),
      currentPeriodEnd: new Date(t.clock.now().getTime() + 7 * DAY).toISOString(),
      canRunBoxes: true,
      trialAvailable: false,
      suspendsAt: null,
      deletesAt: null,
      boxQuota: 1,
      boxesUsed: 0,
    })
    await rpc.boxes.create({ name: "a" })
    await expect(rpc.boxes.create({ name: "b" })).rejects.toThrow("1 box at a time")
    await expect(rpc.billing.checkout({})).rejects.toMatchObject({ code: "CONFLICT" })
    expect((await rpc.billing.portal()).url).toContain("billing.stripe.test")

    // The trial ends and Stripe charges the card: three boxes.
    await stripeMoves(subscription.id, "active")
    expect(await rpc.billing.status()).toMatchObject({ subscription: "active", boxQuota: 3 })
  })

  test("signature, idempotency and unknown events", async () => {
    t = await setup()
    const { subscription } = await checkout("ada@example.org")
    const event = eventOf("customer.subscription.updated", subscription, evt())
    const bad = await t.webhook(event, "whsec_wrong")
    expect(bad.status).toBe(400)
    const unsigned = await t.api.request("/api/stripe/webhook", {
      method: "POST",
      body: JSON.stringify(event),
    })
    expect(unsigned.status).toBe(400)

    expect(await (await t.webhook(event)).json()).toEqual({ received: true })
    // Stripe delivers again: acknowledged, not processed twice.
    t.billing.setStatus(subscription.id, "past_due")
    expect(await (await t.webhook(event)).json()).toEqual({ received: true, duplicate: true })
    expect((await sub(subscription.id))?.status).toBe("trialing")

    const other = eventOf("customer.updated", {} as never, evt())
    expect((await t.webhook(other)).status).toBe(200)
    const rows = await t.db.select().from(stripeEvents)
    expect(rows.every((r) => r.processedAt)).toBe(true)
    expect(rows.map((r) => r.type)).toContain("customer.updated")
  })

  test("a subscription of a customer we do not know is ignored", async () => {
    t = await setup()
    const s = subscriptionObject({
      id: "sub_elsewhere",
      customer: "cus_elsewhere",
      customerId: "cus_x",
      status: "active",
      price: PRICE,
      quantity: 1,
      created: created(),
      trialEnd: null,
      periodEnd: created() + 30 * 86_400,
      fingerprint: null,
    })
    t.billing.subscriptions.set(s.id, s)
    expect((await t.webhook(eventOf("customer.subscription.created", s, evt()))).status).toBe(200)
    expect(await t.db.select().from(subscriptions)).toEqual([])
    expect(t.lines.some((l) => l.event === "billing.unknown_customer")).toBe(true)
  })

  test("a subscription object reads as the control plane needs it", () => {
    const s = subscriptionObject({
      id: "sub_1",
      customer: "cus_1",
      customerId: "c",
      status: "trialing",
      price: PRICE,
      quantity: 2,
      created: 1_000,
      trialEnd: 2_000,
      periodEnd: 3_000,
      fingerprint: "fp",
    })
    expect(toInfo(s)).toEqual({
      id: "sub_1",
      stripeCustomerId: "cus_1",
      status: "trialing",
      trialEnd: new Date(2_000_000),
      currentPeriodEnd: new Date(3_000_000),
      cardFingerprint: "fp",
    })
    const now = new Date(10 * DAY)
    expect(statusFrom("past_due", new Date(now.getTime() - GRACE_MS + 1), now)).toBe("past_due")
    expect(statusFrom("past_due", new Date(now.getTime() - GRACE_MS), now)).toBe("suspended")
    expect(statusFrom("unpaid", null, now)).toBe("suspended")
    expect(statusFrom("incomplete_expired", null, now)).toBe("canceled")
  })
})

describe("subscription state drives boxes", () => {
  test("past_due: banner for 7 days, then suspended and stopped; paying starts again", async () => {
    t = await setup()
    const { rpc, subscription } = await checkout("ada@example.org")
    await stripeMoves(subscription.id, "active")
    const box = await readyBox(rpc)

    const invoice = (id: string, status: "open" | "paid") =>
      invoiceObject({
        id,
        customer: subscription.customer as string,
        subscription: subscription.id,
        status,
        created: created(),
      })
    const failed = invoice("in_1", "open")
    t.billing.setStatus(subscription.id, "past_due")
    await t.webhook(eventOf("invoice.payment_failed", failed, evt()))
    const status = await rpc.billing.status()
    expect(status).toMatchObject({ subscription: "past_due", canRunBoxes: true, deletesAt: null })
    expect(status.suspendsAt).toBe(new Date(t.clock.now().getTime() + GRACE_MS).toISOString())
    expect((await boxRow(box.id))?.desiredState).toBe("running")

    // The worker's billing sweep suspends and stops after the grace period.
    await ensureJanitor(t.d)
    t.clock.advance(GRACE_MS)
    await t.until(async () => (await boxRow(box.id))?.state === "stopped")
    expect(await rpc.billing.status()).toMatchObject({
      subscription: "suspended",
      canRunBoxes: false,
    })
    await expect(rpc.boxes.start({ id: box.id })).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(rpc.boxes.create({ name: "x" })).rejects.toMatchObject({ code: "FORBIDDEN" })
    // Stripe still says past_due: stays suspended.
    await stripeMoves(subscription.id, "past_due")
    expect((await sub(subscription.id))?.status).toBe("suspended")

    const paid = invoice("in_2", "paid")
    t.billing.setStatus(subscription.id, "active")
    await t.webhook(eventOf("invoice.paid", paid, evt()))
    expect(await sub(subscription.id)).toMatchObject({
      status: "active",
      pastDueSince: null,
      inactiveSince: null,
    })
    expect((await rpc.boxes.start({ id: box.id })).desiredState).toBe("running")
  })

  test("canceled: boxes stop, disks are kept 30 days, then deleted", async () => {
    t = await setup()
    const { rpc, subscription } = await checkout("ada@example.org")
    await stripeMoves(subscription.id, "active")
    const box = await readyBox(rpc)
    await ensureJanitor(t.d)
    const canceledAt = t.clock.now().getTime()
    await stripeMoves(subscription.id, "canceled", "customer.subscription.deleted")
    await t.until(async () => (await boxRow(box.id))?.state === "stopped")
    const status = await rpc.billing.status()
    expect(status).toMatchObject({ subscription: "canceled", canRunBoxes: false, boxQuota: 0 })
    expect(status.deletesAt).toBe(new Date(canceledAt + RETAIN_MS).toISOString())
    // A new trial is not on offer; a new subscription is.
    expect(status.trialAvailable).toBe(false)

    t.clock.advance(canceledAt + RETAIN_MS - DAY - t.clock.now().getTime())
    await t.until(() => true)
    expect((await boxRow(box.id))?.state).toBe("stopped")
    t.clock.advance(DAY)
    await t.until(async () => (await boxRow(box.id))?.state === "deleted", 60_000)
    expect(t.fake.servers.size).toBe(0)
  })

  test("quantity follows the boxes, at least one", async () => {
    t = await setup()
    const { rpc } = await t.client()
    const [row] = await t.db.select().from(subscriptions)
    const id = row?.stripeSubscriptionId ?? ""
    const a = await rpc.boxes.create({ name: "a" })
    await rpc.boxes.create({ name: "b" })
    await t.until(() => t.billing.quantity(id) === 2)
    await rpc.boxes.delete({ id: a.id })
    await t.until(() => t.billing.quantity(id) === 1)
    expect(t.billing.quantity(id)).toBe(1)
  })
})

describe("trial abuse", () => {
  test("one trial per card: a second account with the same card pays at once", async () => {
    t = await setup()
    await checkout("ada@example.org", { card: "fp_shared" })
    const second = await checkout("bob@example.org", { card: "fp_shared" })
    expect(second.input?.trialDays).toBe(7)
    expect(t.billing.trialsEnded).toEqual([second.subscription.id])
    expect(await second.rpc.billing.status()).toMatchObject({ subscription: "active", boxQuota: 3 })
    expect(t.lines.some((l) => l.event === "billing.trial_denied")).toBe(true)
  })

  test("one trial per mailbox and per GitHub account", async () => {
    t = await setup()
    await checkout("a.da@gmail.com", { githubId: "77" })
    const sameMailbox = await t.client("ada+box@googlemail.com", { subscription: null })
    expect(await sameMailbox.rpc.billing.status()).toMatchObject({ trialAvailable: false })
    await sameMailbox.rpc.billing.checkout({})
    expect([...t.billing.sessions.values()].at(-1)?.trialDays).toBeNull()

    // The GitHub account moved to a new user (the old one unlinked it).
    await t.db.update(users).set({ githubId: null }).where(eq(users.email, "a.da@gmail.com"))
    const sameGithub = await t.client("grace@example.org", { subscription: null })
    expect(await sameGithub.rpc.billing.status()).toMatchObject({ trialAvailable: true })
    await t.db.update(users).set({ githubId: "77" }).where(eq(users.id, sameGithub.user.id))
    expect(await sameGithub.rpc.billing.status()).toMatchObject({ trialAvailable: false })
  })

  test("a global cap on trial boxes", async () => {
    t = await setup({ TRIAL_BOX_CAP: "1" })
    const a = await t.client("a@example.org", { subscription: "trialing" })
    const b = await t.client("b@example.org", { subscription: "trialing" })
    const paying = await t.client("c@example.org")
    await a.rpc.boxes.create({ name: "a" })
    await expect(b.rpc.boxes.create({ name: "b" })).rejects.toThrow("fully booked")
    await paying.rpc.boxes.create({ name: "c" })
  })

  test("no subscription, no boxes; no billing account, no portal", async () => {
    t = await setup()
    const { rpc } = await t.client("ada@example.org", { subscription: null })
    expect(await rpc.billing.status()).toMatchObject({
      subscription: null,
      canRunBoxes: false,
      trialAvailable: true,
      boxQuota: 0,
    })
    await expect(rpc.boxes.create({ name: "a" })).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(rpc.billing.portal()).rejects.toMatchObject({ code: "NOT_FOUND" })
  })
})
