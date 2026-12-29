import { describe, expect, test } from "bun:test"
import type { Me, Voucher } from "@workspace/cloud-contract"
import { VOUCHER_REFUSED, VOUCHER_UNKNOWN } from "../src/billing/voucher"
import { customerWithBox, type TestOptions } from "./helpers"

const FREE = { percent_off: 100, duration: "forever" }
const MONTH = { percent_off: 100, duration: "once" }
const HALF = { percent_off: 50, duration: "repeating", duration_in_months: 3 }

async function withCodes(options: TestOptions = {}) {
  const w = await customerWithBox("a@example.com", "voucher-box", options)
  const add = (code: string, coupon: object, over = {}) =>
    w.t.stripe.promotionCodes.set(code, {
      id: `promo_${code}`,
      code,
      customer: null,
      promotion: { coupon },
      ...over,
    })
  add("FREE", FREE)
  add("MONTH", MONTH)
  add("HALF", HALF)
  add("DOLLAR", { amount_off: 500, currency: "usd", duration: "once" })
  add("PRIVATE", FREE, { customer: "cus_other" })
  const order = async (voucher?: string) => {
    await w.b.rpc("billing/checkout", { boxId: w.box.id, voucher })
    const call = w.t.outbound.findLast((c) => c.url.endsWith("/v1/checkout/sessions"))
    return new URLSearchParams(call?.body)
  }
  return { ...w, order }
}

/** What the customer reads when a call is refused. */
const refusal = (call: Promise<unknown>) =>
  call.then(
    () => null,
    (err) => err.data.json.message,
  )

describe("vouchers", () => {
  test("say what they are worth", async () => {
    const { b } = await withCodes()
    const look = (code: string) => b.rpc<Voucher>("billing/voucher", { code })
    expect(await look("free")).toEqual({
      code: "FREE",
      duration: "forever",
      months: null,
      todayCents: 0,
    })
    expect(await look("HALF")).toMatchObject({ months: 3, todayCents: 1450 })
    expect(await refusal(look("NOPE"))).toBe(VOUCHER_UNKNOWN)
    expect(await refusal(look("PRIVATE"))).toBe(VOUCHER_UNKNOWN)
    expect(await refusal(look("DOLLAR"))).toBe(VOUCHER_REFUSED)
  })

  test("free for good needs no card and no trial", async () => {
    const { order } = await withCodes()
    const form = await order("FREE")
    expect(form.get("discounts[0][promotion_code]")).toBe("promo_FREE")
    expect(form.get("payment_method_collection")).toBe("if_required")
    expect(form.get("subscription_data[trial_period_days]")).toBeNull()
    expect(form.get("cancel_url")).toContain("voucher=FREE")
  })

  test("a free month takes the card and replaces the trial", async () => {
    const { b, order } = await withCodes()
    const form = await order("MONTH")
    expect(form.get("payment_method_collection")).toBe("always")
    expect(form.get("subscription_data[trial_period_days]")).toBeNull()
    // Not ordered yet: without the code the trial is still there.
    expect((await b.rpc<Me>("me")).billing.trialAvailable).toBe(true)
    expect((await order()).get("subscription_data[trial_period_days]")).toBe("7")
  })

  test("a wrong code or one that Stripe refuses makes no order", async () => {
    let refuse = false
    const { t, order } = await withCodes({
      respond: (c) =>
        refuse && c.url.endsWith("/v1/checkout/sessions")
          ? Response.json({ error: {} }, { status: 400 })
          : undefined,
    })
    expect(await refusal(order("NOPE"))).toBe(VOUCHER_UNKNOWN)
    refuse = true
    expect(await refusal(order("FREE"))).toBe(VOUCHER_REFUSED)
    expect(t.stripe.sessions.size).toBe(0)
  })

  test("the box knows its next charge", async () => {
    const { t, order, payWithoutWebhook, getBox } = await withCodes()
    await order("FREE")
    await payWithoutWebhook()
    const sub = t.stripe.subscriptions.get("sub_test_1") ?? {}
    const end = Math.floor(t.clock.now / 1000) + 30 * 86400
    const discount = (coupon: object, ends: number | null) => ({ end: ends, source: { coupon } })
    const nextCharge = async (discounts: object[]) => {
      Object.assign(sub, {
        status: "active",
        trial_end: null,
        items: { data: [{ current_period_end: end, price: { unit_amount: 2900 } }] },
        discounts,
      })
      await t.advance(7 * 60 * 60, 600)
      return (await getBox()).subscription.nextChargeCents
    }
    expect(await nextCharge([discount(FREE, null)])).toBe(0)
    expect(await nextCharge([discount(HALF, end + 86400)])).toBe(1450)
    // Over before the next charge.
    expect(await nextCharge([discount(HALF, end)])).toBeNull()
    expect(await nextCharge([])).toBeNull()
  })
})
