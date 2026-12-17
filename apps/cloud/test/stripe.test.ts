import { describe, expect, test } from "bun:test"
import { signStripePayload, toStripeForm, verifyStripeSignature } from "../src/billing/stripe"

const NOW = Date.UTC(2026, 11, 17, 12, 0, 0)
const SECRET = "whsec_unit"
const PAYLOAD = '{"id":"evt_1","type":"ping"}'

describe("stripe signature", () => {
  test("accepts a valid signature", async () => {
    const header = await signStripePayload(PAYLOAD, SECRET, NOW)
    expect(await verifyStripeSignature(PAYLOAD, header, SECRET, NOW)).toBe(true)
    expect(await verifyStripeSignature(PAYLOAD, header, SECRET, NOW + 299_000)).toBe(true)
  })
  test("accepts any of several v1 signatures (secret rotation)", async () => {
    const header = await signStripePayload(PAYLOAD, SECRET, NOW)
    const t = header.split(",")[0]
    const v1 = header.split(",")[1]
    expect(
      await verifyStripeSignature(PAYLOAD, `${t},v1=${"0".repeat(64)},${v1}`, SECRET, NOW),
    ).toBe(true)
  })
  test("rejects a wrong secret", async () => {
    const header = await signStripePayload(PAYLOAD, "whsec_other", NOW)
    expect(await verifyStripeSignature(PAYLOAD, header, SECRET, NOW)).toBe(false)
  })
  test("rejects a stale or future timestamp", async () => {
    const header = await signStripePayload(PAYLOAD, SECRET, NOW)
    expect(await verifyStripeSignature(PAYLOAD, header, SECRET, NOW + 301_000)).toBe(false)
    expect(await verifyStripeSignature(PAYLOAD, header, SECRET, NOW - 301_000)).toBe(false)
  })
  test("rejects a changed payload and malformed headers", async () => {
    const header = await signStripePayload(PAYLOAD, SECRET, NOW)
    expect(await verifyStripeSignature(`${PAYLOAD} `, header, SECRET, NOW)).toBe(false)
    expect(await verifyStripeSignature(PAYLOAD, null, SECRET, NOW)).toBe(false)
    expect(await verifyStripeSignature(PAYLOAD, "t=abc,v1=00", SECRET, NOW)).toBe(false)
    expect(await verifyStripeSignature(PAYLOAD, `t=${NOW / 1000}`, SECRET, NOW)).toBe(false)
  })
})

describe("stripe form encoding", () => {
  test("flattens nested objects and arrays", () => {
    const form = toStripeForm({
      mode: "subscription",
      line_items: [{ price: "price_1", quantity: 1 }],
      subscription_data: { trial_period_days: 7, metadata: { box_id: "box_1" } },
      skip: undefined,
    })
    expect(form.toString()).toBe(
      "mode=subscription&line_items%5B0%5D%5Bprice%5D=price_1&line_items%5B0%5D%5Bquantity%5D=1&subscription_data%5Btrial_period_days%5D=7&subscription_data%5Bmetadata%5D%5Bbox_id%5D=box_1",
    )
  })
})
