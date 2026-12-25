import { describe, expect, test } from "bun:test"
import type { Box } from "@workspace/cloud-contract"
import { subscriptions } from "@workspace/cloud-db"
import { customerWithBox, ORIGIN, type Outbound } from "./helpers"

const lastPortal = (calls: Outbound[]) =>
  new URLSearchParams(calls.findLast((c) => c.url.endsWith("/billing_portal/sessions"))?.body)

/** Follows a return URL we gave Stripe. */
const follow = async (
  b: { request(path: string): Promise<Response> },
  url: string | null,
  sessionId = "",
) => {
  const path = (url ?? "").replace(ORIGIN, "").replace("{CHECKOUT_SESSION_ID}", sessionId)
  return (await b.request(path)).headers.get("location")
}

/** A ready box whose customer Stripe knows. */
async function paidBox() {
  const w = await customerWithBox()
  await w.b.rpc("billing/checkout", { boxId: w.box.id })
  await w.makeReady()
  await w.subscription("updated", { status: "active" })
  return w
}

describe("a payment without a webhook", () => {
  test("counts when the customer lands on the panel again", async () => {
    const { t, b, box, payWithoutWebhook, getBox } = await customerWithBox()
    await b.rpc("billing/checkout", { boxId: box.id })
    const url = new URLSearchParams(
      t.outbound.find((c) => c.url.endsWith("/v1/checkout/sessions"))?.body,
    ).get("success_url")
    await payWithoutWebhook()
    expect(await follow(b, url, "cs_test_1")).toBe(
      `/boxes/provisioning?id=${box.id}&session_id=cs_test_1`,
    )
    expect(await getBox()).toMatchObject({
      state: "provisioning",
      subscription: { status: "trialing" },
    })
  })

  test("only for the own box and its own checkout", async () => {
    const { t, b, box, payWithoutWebhook, getBox } = await customerWithBox()
    await b.rpc("billing/checkout", { boxId: box.id })
    await payWithoutWebhook()
    const url = `/api/billing/return?box=${box.id}&session_id=`
    const other = await t.signUp("other@example.com")
    expect(await follow(other, `${url}cs_test_1`)).toBe("/boxes")
    expect(await follow(t.browser(), `${url}cs_test_1`)).toBe("/boxes")
    await follow(b, `${url}cs_test_999`)
    expect((await getBox()).subscription.status).toBe("none")
  })

  test("is found by the janitor when the customer never comes back", async () => {
    const { t, b, box, payWithoutWebhook, getBox } = await customerWithBox()
    await t.advance(5)
    await b.rpc("billing/checkout", { boxId: box.id })
    await payWithoutWebhook()
    await t.advance(12 * 60, 30)
    expect((await getBox()).state).toBe("ready")
    expect((await t.db.query.boxes.findFirst())?.checkoutSessionId).toBeNull()
  })

  test("an open checkout stays open", async () => {
    const { t, b, box } = await customerWithBox()
    await b.rpc("billing/checkout", { boxId: box.id })
    await t.advance(30 * 60, 60)
    expect(t.stripe.sessions.get("cs_test_1")?.status).toBe("open")
    expect((await t.db.query.boxes.findFirst())?.checkoutSessionId).toBe("cs_test_1")
  })
})

describe("an unpaid subscription", () => {
  test("is replaced by a new checkout, and ends only once that is paid", async () => {
    const { t, b, box, subscription, getBox } = await paidBox()
    await subscription("updated", { status: "past_due" })
    expect(await b.rpcStatus("billing/checkout", { boxId: box.id })).toBe(409)
    await subscription("updated", { status: "unpaid" })
    await t.advance(60)
    await b.rpc("billing/checkout", { boxId: box.id })
    expect(t.stripe.subscriptions.get("sub_test_1")?.status).toBe("unpaid")
    await subscription("created", { subscription: "sub_new", status: "active" })
    expect(t.stripe.subscriptions.get("sub_test_1")?.status).toBe("canceled")
    expect(t.stripe.subscriptions.get("sub_new")?.status).toBe("active")
    await t.advance(60)
    expect(await getBox()).toMatchObject({ state: "ready", subscription: { status: "active" } })
  })
})

describe("the customer portal", () => {
  test("opens as a whole without a flow", async () => {
    const { t, b } = await paidBox()
    await b.rpc("billing/portal")
    const form = lastPortal(t.outbound)
    expect(form.has("flow_data[type]")).toBe(false)
    expect(await follow(b, form.get("return_url"))).toBe("/billing")
  })

  test("a card changed in the whole portal counts for every box, an unchanged one for none", async () => {
    const { t, b } = await paidBox()
    const sub = t.stripe.subscriptions.get("sub_test_1") as Record<string, unknown>
    t.stripe.customer.invoice_settings = { default_payment_method: "pm_old" }
    await b.rpc("billing/portal")
    const back = lastPortal(t.outbound).get("return_url")
    await follow(b, back)
    // Checkout stored this one, and the customer changed nothing.
    expect(sub.default_payment_method).toBe("pm_test_card")
    t.stripe.customer.invoice_settings = { default_payment_method: "pm_new" }
    await follow(b, back)
    expect(sub.default_payment_method).toBe("pm_new")
  })

  test("cancels one box, and the panel knows at once", async () => {
    const { t, b, box, getBox } = await paidBox()
    await b.rpc("billing/portal", { boxId: box.id, flow: "cancel" })
    const form = lastPortal(t.outbound)
    expect(form.get("flow_data[type]")).toBe("subscription_cancel")
    expect(form.get("flow_data[subscription_cancel][subscription]")).toBe("sub_test_1")
    expect(form.get("flow_data[after_completion][type]")).toBe("redirect")
    Object.assign(t.stripe.subscriptions.get("sub_test_1") ?? {}, { cancel_at: 1 })
    const back = form.get("flow_data[after_completion][redirect][return_url]")
    expect(await follow(b, back)).toBe("/billing")
    expect((await getBox()).subscription.cancelAtPeriodEnd).toBe(true)
    // Stripe refuses to cancel twice: the whole portal offers to keep it instead.
    await b.rpc("billing/portal", { boxId: box.id, flow: "cancel" })
    expect(lastPortal(t.outbound).has("flow_data[type]")).toBe(false)
  })

  test("needs a box with a running subscription to cancel", async () => {
    const { b, box, subscription } = await paidBox()
    expect(await b.rpcStatus("billing/portal", { flow: "cancel" })).toBe(400)
    await subscription("deleted", { status: "canceled" })
    expect(await b.rpcStatus("billing/portal", { boxId: box.id, flow: "cancel" })).toBe(409)
  })

  test("a new card is used for the subscription, not only stored", async () => {
    const { t, b, box } = await paidBox()
    await b.rpc("billing/portal", { boxId: box.id, flow: "payment_method" })
    const form = lastPortal(t.outbound)
    expect(form.get("flow_data[type]")).toBe("payment_method_update")
    t.stripe.customer.invoice_settings = { default_payment_method: "pm_new" }
    await follow(b, form.get("flow_data[after_completion][redirect][return_url]"))
    expect(t.stripe.subscriptions.get("sub_test_1")?.default_payment_method).toBe("pm_new")
    expect(await t.db.select().from(subscriptions)).toHaveLength(1)
  })

  for (const status of ["past_due", "unpaid"])
    test(`a new card pays the open invoice of a box that is ${status}`, async () => {
      const { t, b, box, subscription, getBox } = await paidBox()
      await subscription("updated", { status })
      t.stripe.openInvoices.set("sub_test_1", "in_open")
      const url = `/api/billing/return?flow=payment_method&box=${box.id}`
      t.stripe.customer.invoice_settings = { default_payment_method: "pm_bad" }
      t.stripe.declined.add("pm_bad")
      expect(await follow(b, url)).toBe("/billing")
      expect((await getBox()).subscription.status).toBe(status as "unpaid")
      t.stripe.customer.invoice_settings = { default_payment_method: "pm_new" }
      expect(await follow(b, url)).toBe("/billing")
      expect(t.stripe.openInvoices.size).toBe(0)
      await t.advance(60)
      expect(await getBox()).toMatchObject({ state: "ready", subscription: { status: "active" } })
    })

  test("another customer's box stays out of reach", async () => {
    const { t, b } = await paidBox()
    const other = await t.signUp("other@example.com")
    const box = await other.rpc<Box>("boxes/create", {
      name: "theirs",
      location: "fsn1",
      size: "standard",
    })
    expect(await b.rpcStatus("billing/portal", { boxId: box.id, flow: "cancel" })).toBe(404)
  })
})

describe("keeping a canceled subscription", () => {
  // Classic subscriptions have the first form, the portal sets only the date on newer ones.
  for (const canceled of [
    { cancel_at_period_end: true, cancel_at: null },
    { cancel_at_period_end: false, cancel_at: 1 },
  ])
    test(`works for ${JSON.stringify(canceled)}`, async () => {
      const { t, b, box, getBox } = await paidBox()
      const sub = t.stripe.subscriptions.get("sub_test_1") as Record<string, unknown>
      Object.assign(sub, canceled)
      await follow(b, `/api/billing/return?flow=cancel&box=${box.id}`)
      expect((await getBox()).subscription.cancelAtPeriodEnd).toBe(true)
      const kept = await b.rpc<Box>("billing/keep", { boxId: box.id })
      expect(kept.subscription).toMatchObject({ status: "active", cancelAtPeriodEnd: false })
      expect(sub).toMatchObject({ cancel_at_period_end: false, cancel_at: null })
      const other = await t.signUp("other@example.com")
      expect(await other.rpcStatus("billing/keep", { boxId: box.id })).toBe(404)
    })

  test("is too late once it ended, even when we have not heard of that yet", async () => {
    const { t, b, box, getBox } = await paidBox()
    Object.assign(t.stripe.subscriptions.get("sub_test_1") ?? {}, {
      status: "canceled",
      cancel_at_period_end: true,
    })
    expect(await b.rpcStatus("billing/keep", { boxId: box.id })).toBe(409)
    expect((await getBox()).subscription.status).toBe("canceled")
    expect(await b.rpcStatus("billing/keep", { boxId: box.id })).toBe(409)
  })
})
