import { expect, test } from "bun:test"
import type { BillingHistory } from "@workspace/cloud-contract"
import { customerWithBox } from "./helpers"

const invoice = (id: string, change: object = {}) => ({
  id,
  number: `AB-${id}`,
  created: 1_797_000_000,
  total: 2900,
  status: "paid",
  hosted_invoice_url: `https://invoice.stripe.com/${id}`,
  parent: { subscription_details: { subscription: "sub_test_1" } },
  ...change,
})

test("shows what was paid, the invoices of every page and the card of the box", async () => {
  const { t, b, box, makeReady } = await customerWithBox()
  await b.rpc("billing/checkout", { boxId: box.id })
  await makeReady()
  t.stripe.lists.charges = [
    { id: "ch_3", amount_captured: 0, amount_refunded: 0 },
    { id: "ch_2", amount_captured: 2900, amount_refunded: 900 },
    { id: "ch_1", amount_captured: 2900, amount_refunded: 0 },
  ]
  t.stripe.lists.invoices = [
    invoice("in_4", { status: "draft" }),
    invoice("in_3", { status: "open" }),
    invoice("in_2"),
    invoice("in_1", { total: 0 }),
  ]
  t.stripe.lists.subscriptions = [
    {
      id: "sub_test_1",
      default_payment_method: {
        card: { brand: "visa", last4: "4242", exp_month: 4, exp_year: 2029 },
      },
    },
    { id: "sub_other", default_payment_method: null },
  ]
  const history = await b.rpc<BillingHistory>("billing/history")
  expect(history.paidCents).toBe(4900)
  expect(history.invoices.map((i) => [i.id, i.status, i.box])).toEqual([
    ["in_3", "open", "flow-box"],
    ["in_2", "paid", "flow-box"],
  ])
  expect(history.cards).toEqual([
    { boxId: box.id, brand: "visa", last4: "4242", expMonth: 4, expYear: 2029 },
  ])
})

test("is empty before the first checkout", async () => {
  const { b } = await customerWithBox()
  expect(await b.rpc<BillingHistory>("billing/history")).toEqual({
    paidCents: 0,
    invoices: [],
    cards: [],
  })
})
