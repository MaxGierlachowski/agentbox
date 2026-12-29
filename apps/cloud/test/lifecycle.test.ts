import { describe, expect, test } from "bun:test"
import {
  type Backup,
  type Box,
  type BoxProgress,
  MAX_BOXES,
  type Me,
} from "@workspace/cloud-contract"
import { boxes, customers, jobs, stripeEvents, subscriptions } from "@workspace/cloud-db"
import { eq } from "drizzle-orm"
import { tick } from "../src/boxes/reconcile"
import { BUILD_SECONDS, TRYING_MESSAGES } from "../src/boxes/state"
import { customerWithBox, fixture, mailEnv, type Outbound, setup, stripeEnv } from "./helpers"

const DAY = 24 * 60 * 60
const input = (name: string) => ({ name, location: "fsn1", size: "standard" })

const checkouts = (calls: Outbound[]) =>
  calls.filter((c) => c.url.endsWith("/v1/checkout/sessions")).map((c) => c.body)

describe("deleting", () => {
  test("a box ends its open checkout and its subscription first", async () => {
    const { t, b, box, makeReady } = await customerWithBox()
    await b.rpc("billing/checkout", { boxId: box.id })
    await makeReady()
    await b.rpc("boxes/delete", { id: box.id, confirmName: box.name })
    expect(t.stripe.subscriptions.get("sub_test_1")?.status).toBe("canceled")
    expect(t.outbound.some((c) => c.url.endsWith("/checkout/sessions/cs_test_1/expire"))).toBe(true)
    await t.advance(10)
    const row = await t.db.query.boxes.findFirst({ where: eq(boxes.id, box.id) })
    expect(row).toMatchObject({ state: "deleted", checkoutSessionId: null })
  })

  test("a box that was paid a moment ago gives the money back", async () => {
    const { t, b, box, payWithoutWebhook } = await customerWithBox()
    await b.rpc("billing/checkout", { boxId: box.id })
    await payWithoutWebhook()
    t.stripe.payments.set("in_test_1", ["pi_1"])
    await b.rpc("boxes/delete", { id: box.id, confirmName: box.name })
    expect(t.stripe.refunded).toEqual(["pi_1"])
    expect(t.stripe.subscriptions.get("sub_test_1")?.status).toBe("canceled")
  })

  test("a box in use does not", async () => {
    const { t, b, box, makeReady } = await customerWithBox()
    await b.rpc("billing/checkout", { boxId: box.id })
    await makeReady()
    Object.assign(t.stripe.sessions.get("cs_test_1") ?? {}, {
      status: "complete",
      subscription: "sub_test_1",
    })
    t.stripe.payments.set("in_test_1", ["pi_1"])
    await b.rpc("boxes/delete", { id: box.id, confirmName: box.name })
    expect(t.stripe.refunded).toEqual([])
    expect(t.stripe.subscriptions.get("sub_test_1")?.status).toBe("canceled")
  })

  test("a box stays when Stripe cannot cancel", async () => {
    const { t, b, box, makeReady, getBox } = await customerWithBox("a@example.com", "stays", {
      respond: (c) =>
        c.method === "DELETE" ? Response.json({ error: {} }, { status: 500 }) : undefined,
    })
    await makeReady()
    expect(await b.rpcStatus("boxes/delete", { id: box.id, confirmName: box.name })).toBe(502)
    await t.advance(10)
    expect((await getBox()).state).toBe("ready")
  })

  test("start does not undo it, and nothing opens any more", async () => {
    const { t, b, box, makeReady } = await customerWithBox()
    await makeReady()
    t.provider.failNext.destroy = 5
    await b.rpc("boxes/delete", { id: box.id, confirmName: box.name })
    expect(await b.rpcStatus("boxes/start", { id: box.id })).toBe(409)
    expect(await b.rpcStatus("boxes/openUrl", { id: box.id })).toBe(412)
    expect(await b.rpcStatus("billing/checkout", { boxId: box.id })).toBe(409)
    // Destroy keeps trying, however often it fails.
    await t.advance(30 * 60, 30)
    expect(await t.provider.listByLabel({})).toHaveLength(0)
  })

  test("an account also deletes the Stripe customer; what is already gone is fine", async () => {
    const { t, b, box, makeReady } = await customerWithBox("bye@example.com")
    await b.rpc("billing/checkout", { boxId: box.id })
    await makeReady()
    t.stripe.subscriptions.clear() // canceled and purged in the dashboard
    await b.rpc("account/delete", { confirmEmail: "bye@example.com" })
    expect(
      t.outbound.some((c) => c.method === "DELETE" && c.url.endsWith("/v1/customers/cus_test_1")),
    ).toBe(true)
    await t.advance(10)
    expect(await t.provider.listByLabel({})).toHaveLength(0)
  })
})

describe("subscriptions", () => {
  test("one for a deleted box is refunded and canceled", async () => {
    const { t, b, box, subscription } = await customerWithBox()
    await b.rpc("boxes/delete", { id: box.id, confirmName: box.name })
    t.stripe.payments.set("in_test_1", ["pi_1"])
    expect((await subscription("created", { status: "active" })).status).toBe(200)
    expect(t.stripe.refunded).toEqual(["pi_1"])
    expect(t.stripe.subscriptions.get("sub_test_1")?.status).toBe("canceled")
    await t.advance(30)
    expect(await t.provider.listByLabel({})).toHaveLength(0)
  })

  test("a duplicate that cannot be canceled fails the webhook until it can", async () => {
    let down = true
    const { t, box, vars, makeReady } = await customerWithBox("d@example.com", "dup-box", {
      respond: (c) =>
        down && c.method === "DELETE" ? Response.json({ error: {} }, { status: 500 }) : undefined,
    })
    await makeReady()
    t.stripe.payments.set("in_test_1", ["pi_dup"])
    const event = await fixture("customer.subscription.created", {
      ...vars,
      subscription: "sub_dup",
      status: "active",
      event_id: "evt_dup",
    })
    expect((await t.webhook(event)).status).toBe(500)
    expect(await t.db.select().from(subscriptions)).toHaveLength(1)
    down = false
    expect((await t.webhook(event)).status).toBe(200)
    expect(t.stripe.refunded).toEqual(["pi_dup"])
    expect(t.stripe.subscriptions.get("sub_dup")?.status).toBe("canceled")
    const kept = await t.db.query.subscriptions.findFirst({
      where: eq(subscriptions.boxId, box.id),
    })
    expect(kept).toMatchObject({ id: "sub_test_1", status: "trialing" })
  })

  test("the database allows one live subscription per box", async () => {
    const { t, box, vars, subscription } = await customerWithBox()
    await subscription("created")
    const second = t.db.insert(subscriptions).values({
      id: "sub_x",
      customerId: vars.customer_id,
      boxId: box.id,
      status: "active",
      statusChangedAt: 0,
      updatedAt: 0,
    })
    expect((async () => await second)()).rejects.toThrow()
  })

  test("an event that failed halfway is processed on the next delivery", async () => {
    let down = true
    const { t, subscription } = await customerWithBox("h@example.com", "half", {
      respond: (c) =>
        down && c.url.includes("/subscriptions/")
          ? Response.json({ error: {} }, { status: 500 })
          : undefined,
    })
    expect((await subscription("created")).status).toBe(500)
    expect(await t.db.select().from(stripeEvents)).toHaveLength(0)
    down = false
    expect((await subscription("created")).status).toBe(200)
    expect(await t.db.query.subscriptions.findFirst()).toMatchObject({ status: "trialing" })
  })

  test("a cancellation in the billing portal shows as ending", async () => {
    const { t, b, vars, subscription, getBox } = await customerWithBox()
    await subscription("created")
    const event = await fixture("customer.subscription.updated", { ...vars, event_id: "evt_c" })
    event.data.object.cancel_at = vars.period_end
    event.data.object.cancel_at_period_end = false
    await t.webhook(event)
    expect((await b.rpc<Me>("me")).billing.cancelAtPeriodEnd).toBe(true)
    expect((await getBox()).subscription.cancelAtPeriodEnd).toBe(true)
  })

  test("changes without a webhook arrive with the six hour resync", async () => {
    const { t, makeReady, getBox } = await customerWithBox()
    await makeReady()
    t.stripe.subscriptions.delete("sub_test_1")
    await t.advance(5 * 60 * 60, 600)
    expect((await getBox()).subscription.status).toBe("trialing")
    await t.advance(2 * 60 * 60, 600)
    expect(await getBox()).toMatchObject({
      state: "suspended",
      subscription: { status: "canceled" },
    })
  })

  test("a refund Stripe refuses does not keep the subscription alive", async () => {
    const { t, b, box, subscription } = await customerWithBox("r@example.com", "refund", {
      respond: (c) =>
        c.url.endsWith("/refunds")
          ? Response.json({ error: { code: "charge_disputed" } }, { status: 400 })
          : undefined,
    })
    await b.rpc("boxes/delete", { id: box.id, confirmName: box.name })
    t.stripe.payments.set("in_test_1", ["pi_1"])
    expect((await subscription("created", { status: "active" })).status).toBe(200)
    expect(t.stripe.subscriptions.get("sub_test_1")?.status).toBe("canceled")
  })

  test("one made by hand without a box is left alone", async () => {
    const { t, subscription } = await customerWithBox()
    await subscription("created", { box_id: "", status: "active" })
    expect(t.stripe.subscriptions.get("sub_test_1")?.status).toBe("active")
    expect(await t.db.select().from(subscriptions)).toHaveLength(0)
  })

  test("billing shows the payment that needs action, each box its own", async () => {
    const { t, b, box, subscription } = await customerWithBox()
    await subscription("created", { status: "active" })
    await t.db.update(customers).set({ trialUsed: true })
    const second = await b.rpc<Box>("boxes/create", input("second"))
    const other = { subscription: "sub_2", box_id: second.id }
    await subscription("created", { ...other, status: "past_due" })
    await subscription("updated", { status: "active" })
    expect((await b.rpc<Me>("me")).billing.status).toBe("past_due")
    const list = await b.rpc<Box[]>("boxes/list")
    const grace = new Date(t.clock.now + 7 * DAY * 1000).toISOString()
    expect(list.map((x) => [x.id, x.subscription.status, x.subscription.powerOffAt])).toEqual([
      [box.id, "active", null],
      [second.id, "past_due", grace],
    ])
    expect(await b.rpcStatus("billing/checkout", { boxId: second.id })).toBe(409)
  })
})

describe("checkout", () => {
  test("a new one closes the one before", async () => {
    const { t, b, box } = await customerWithBox()
    await b.rpc("billing/checkout", { boxId: box.id })
    await b.rpc("billing/checkout", { boxId: box.id })
    expect(t.outbound.filter((c) => c.url.endsWith("/expire")).map((c) => c.url)).toEqual([
      "https://api.stripe.com/v1/checkout/sessions/cs_test_1/expire",
    ])
    expect((await t.db.query.boxes.findFirst())?.checkoutSessionId).toBe("cs_test_2")
  })

  test("one that was just paid counts, before its webhook arrives", async () => {
    const { t, b, box, vars } = await customerWithBox("p@example.com", "paid", {
      respond: (c) => {
        if (c.url.endsWith("/expire")) return Response.json({ error: {} }, { status: 400 })
        if (c.url.endsWith("/checkout/sessions/cs_test_1"))
          return Response.json({ subscription: "sub_test_1" })
      },
    })
    await b.rpc("billing/checkout", { boxId: box.id })
    const { data } = await fixture("customer.subscription.created", { ...vars, event_id: "x" })
    t.stripe.subscriptions.set("sub_test_1", data.object)
    expect(await b.rpcStatus("billing/checkout", { boxId: box.id })).toBe(409)
    expect((await b.rpc<Me>("me")).billing.status).toBe("trialing")
  })

  test("brings a box back after its subscription ended, without a trial", async () => {
    const { t, b, box, subscription, makeReady, getBox } = await customerWithBox()
    await makeReady()
    const server = (await t.db.query.boxes.findFirst())?.providerServerId
    await subscription("deleted", { status: "canceled" })
    await t.advance(20)
    const ended = await getBox()
    expect(ended.state).toBe("suspended")
    expect(Date.parse(ended.subscription.deletesAt ?? "")).toBeGreaterThan(
      t.clock.now + 29 * DAY * 1000,
    )
    await b.rpc("billing/checkout", { boxId: box.id })
    const form = new URLSearchParams(checkouts(t.outbound).at(-1))
    expect(form.has("subscription_data[trial_period_days]")).toBe(false)
    await subscription("created", { subscription: "sub_again", status: "active" })
    await t.advance(60)
    expect(await getBox()).toMatchObject({ state: "ready", subscription: { status: "active" } })
    // The same server, so the data is still there.
    expect((await t.db.query.boxes.findFirst())?.providerServerId).toBe(server as string)
  })

  test("live keys sell nothing while boxes are simulated", async () => {
    const env = { STRIPE_SECRET_KEY: "sk_live_test_only" }
    const { t, b, box } = await customerWithBox("l@example.com", "live", { env })
    expect(await b.rpcStatus("billing/checkout", { boxId: box.id })).toBe(412)
    expect(checkouts(t.outbound)).toHaveLength(0)
  })

  test("is rate limited", async () => {
    const { b, box } = await customerWithBox()
    for (let i = 0; i < 20; i++) await b.rpc("billing/checkout", { boxId: box.id })
    expect(await b.rpcStatus("billing/checkout", { boxId: box.id })).toBe(429)
  })
})

describe("30 days after the end", () => {
  test("a disk survives when Stripe has the subscription active again", async () => {
    const { t, subscription, makeReady } = await customerWithBox()
    await makeReady()
    await subscription("updated", { status: "unpaid" })
    await t.advance(60)
    // Paid, but no webhook ever arrives.
    const paid = t.stripe.subscriptions.get("sub_test_1") as { status: string }
    paid.status = "active"
    t.clock.now += 31 * DAY * 1000
    await t.advance(60)
    expect((await t.db.query.boxes.findFirst())?.state).toBe("ready")
    expect((await t.db.query.subscriptions.findFirst())?.status).toBe("active")
  })

  test("a disk survives when it was just paid for again", async () => {
    let paid = false
    const { t, b, box, vars, subscription, makeReady, getBox } = await customerWithBox(
      "again@example.com",
      "again",
      {
        respond: (c) => {
          if (!paid) return undefined
          if (c.url.endsWith("/expire")) return Response.json({ error: {} }, { status: 400 })
          if (c.url.endsWith("/checkout/sessions/cs_test_1"))
            return Response.json({ subscription: "sub_again" })
        },
      },
    )
    await makeReady()
    await subscription("deleted", { status: "canceled" })
    t.clock.now += 29 * DAY * 1000
    await b.rpc("billing/checkout", { boxId: box.id })
    const change = { subscription: "sub_again", status: "active", event_id: "x" }
    const { data } = await fixture("customer.subscription.created", { ...vars, ...change })
    t.stripe.subscriptions.set("sub_again", data.object)
    paid = true
    t.clock.now += 2 * DAY * 1000
    await t.advance(60)
    expect(await getBox()).toMatchObject({ state: "ready", subscription: { status: "active" } })
    expect(t.stripe.subscriptions.get("sub_again")?.status).toBe("active")
  })

  test("without a payment the box is deleted", async () => {
    const { t, subscription, makeReady } = await customerWithBox()
    await makeReady()
    await subscription("deleted", { status: "canceled" })
    await t.advance(60)
    t.clock.now += 31 * DAY * 1000
    await t.advance(60)
    expect((await t.db.query.boxes.findFirst())?.state).toBe("deleted")
    expect(await t.provider.listByLabel({})).toHaveLength(0)
  })
})

describe("creating boxes", () => {
  test("parallel requests do not get past the trial limit", async () => {
    const t = await setup({ env: stripeEnv })
    const b = await t.signUp("many@example.com")
    await Promise.all(["one", "two", "three"].map((n) => b.rpcStatus("boxes/create", input(n))))
    expect(await b.rpc<Box[]>("boxes/list")).toHaveLength(1)
  })

  test("parallel requests do not get past the box limit", async () => {
    const { t, b, subscription } = await customerWithBox()
    await subscription("created", { status: "active" })
    await t.db.update(customers).set({ trialUsed: true })
    const names = ["b-1", "b-2", "b-3", "b-4", "b-5"]
    await Promise.all(names.map((n) => b.rpcStatus("boxes/create", input(n))))
    expect((await b.rpc<Box[]>("boxes/list")).length).toBeLessThanOrEqual(MAX_BOXES)
  })

  test("two customers asking for one name: one gets it, the other a conflict", async () => {
    const t = await setup()
    const a = await t.signUp("a@example.com")
    const b = await t.signUp("b@example.com")
    const statuses = await Promise.all(
      [a, b].map((x) => x.rpcStatus("boxes/create", input("wanted"))),
    )
    expect(statuses.sort()).toEqual([200, 409])
  })

  test("a box nobody paid for gives its name back after 7 days", async () => {
    const { t, b } = await customerWithBox()
    await t.advance(6 * DAY, 6 * 60 * 60)
    expect(await b.rpc<Box[]>("boxes/list")).toHaveLength(1)
    await t.advance(2 * DAY, 6 * 60 * 60)
    expect(await b.rpc<Box[]>("boxes/list")).toHaveLength(0)
    expect((await t.db.query.boxes.findFirst())?.state).toBe("deleted")
  })
})

describe("start and stop", () => {
  test("a stopped box can be started again after an overdue payment arrives", async () => {
    const { t, b, box, subscription, makeReady, getBox } = await customerWithBox()
    await makeReady()
    await b.rpc("boxes/stop", { id: box.id })
    await t.advance(60)
    await subscription("updated", { status: "unpaid" })
    await t.advance(60)
    expect((await getBox()).state).toBe("suspended")
    await subscription("updated", { status: "active" })
    await t.advance(60)
    expect((await getBox()).state).toBe("stopped")
  })

  test("a failing start keeps trying and never offers a rebuild", async () => {
    const { t, b, box, makeReady, getBox } = await customerWithBox()
    await makeReady()
    await b.rpc("boxes/stop", { id: box.id })
    await t.advance(20)
    t.provider.failNext.start = 6
    await b.rpc("boxes/start", { id: box.id })
    await t.advance(10)
    expect(await getBox()).toMatchObject({ state: "stopped", error: TRYING_MESSAGES.start })
    expect(await b.rpcStatus("boxes/retry", { id: box.id })).toBe(409)
    await t.advance(45 * 60, 30)
    expect(await getBox()).toMatchObject({ state: "ready", error: null })
  })

  test("changing your mind drops the waiting job", async () => {
    const { t, b, box, makeReady, getBox } = await customerWithBox()
    await makeReady()
    await b.rpc("boxes/stop", { id: box.id })
    await t.advance(20)
    t.provider.failNext.start = 1
    await b.rpc("boxes/start", { id: box.id })
    await t.advance(5)
    expect((await b.rpc<Box>("boxes/stop", { id: box.id })).error).toBeNull()
    await t.advance(60)
    expect(await getBox()).toMatchObject({ state: "stopped", error: null })
    const open = (await t.db.select().from(jobs)).filter((j) => j.doneAt === null)
    expect(open).toHaveLength(0)
  })

  test("a system that ignores the shutdown is powered off after two minutes", async () => {
    const { t, b, box, makeReady, getBox } = await customerWithBox()
    await makeReady()
    t.provider.ignoreShutdown = true
    await b.rpc("boxes/stop", { id: box.id })
    await t.advance(110, 10)
    expect((await getBox()).state).toBe("ready")
    await t.advance(40, 10)
    expect(await getBox()).toMatchObject({ state: "stopped", error: null })
    const [server] = await t.provider.listByLabel({})
    expect(server?.status).toBe("off")
  })

  test("rebuilding a box that worked before needs its name", async () => {
    const { t, b, box, makeReady, getBox } = await customerWithBox()
    await makeReady()
    await t.provider.destroy((await t.provider.listByLabel({}))[0]?.id ?? "")
    await t.advance(5)
    expect((await getBox()).state).toBe("failed")
    expect(await b.rpcStatus("boxes/retry", { id: box.id })).toBe(400)
    await b.rpc("boxes/retry", { id: box.id, confirmName: box.name })
    const progress = await b.rpc<BoxProgress>("boxes/progress", { id: box.id })
    expect(progress.etaSeconds).toBe(BUILD_SECONDS)
    await t.advance(90)
    expect((await getBox()).state).toBe("ready")
  })
})

describe("restart", () => {
  test("switches the box off, by force if needed, and on again", async () => {
    const { t, b, box, makeReady, getBox } = await customerWithBox()
    expect(await b.rpcStatus("boxes/restart", { id: box.id })).toBe(409)
    await makeReady()
    t.provider.ignoreShutdown = true
    const before = (await getBox()).upSince
    expect((await b.rpc<Box>("boxes/restart", { id: box.id })).error).toContain("restarting")
    expect(await b.rpcStatus("boxes/restart", { id: box.id })).toBe(409)
    await t.advance(3 * 60)
    const after = await getBox()
    expect(after).toMatchObject({ state: "ready", desiredState: "running", error: null })
    expect(after.upSince).not.toBe(before)
  })
})

describe("a box that stops answering", () => {
  test("shows it and mails the owner once", async () => {
    const { t, makeReady, getBox } = await customerWithBox("s@example.com", "quiet", {
      env: mailEnv,
    })
    await makeReady()
    await t.advance(40 * 60, 60)
    expect((await getBox()).silent).toBe(false)

    // A real box reports on its own; this one hangs.
    Object.defineProperty(t.provider, "kind", { value: "hetzner" })
    await t.advance(60 * 60, 60)
    expect((await getBox()).silent).toBe(true)
    const silent = () => t.outbound.filter((c) => c.body.includes("does not answer"))
    expect(silent()).toHaveLength(1)

    Object.defineProperty(t.provider, "kind", { value: "fake" })
    await t.advance(60, 60)
    expect((await getBox()).silent).toBe(false)
  })

  test("mails again when the mail service was down", async () => {
    let down = true
    const { t, makeReady } = await customerWithBox("d@example.com", "quiet", {
      env: mailEnv,
      respond: (c) =>
        down && c.body.includes("does not answer")
          ? new Response(null, { status: 500 })
          : undefined,
    })
    await makeReady()
    Object.defineProperty(t.provider, "kind", { value: "hetzner" })
    await t.advance(30 * 60, 60)
    const tries = () => t.outbound.filter((c) => c.body.includes("does not answer")).length
    expect(tries()).toBeGreaterThan(1)
    down = false
    const before = tries()
    await t.advance(30 * 60, 60)
    expect(tries()).toBe(before + 1)
  })

  test("says nothing after an outage of ours", async () => {
    const { t, makeReady } = await customerWithBox("o@example.com", "fine", { env: mailEnv })
    await makeReady()
    Object.defineProperty(t.provider, "kind", { value: "hetzner" })
    await t.advance(60 * 60, 60 * 60)
    expect(t.outbound.some((c) => c.body.includes("does not answer"))).toBe(false)
  })
})

describe("emails", () => {
  const mails = (calls: Outbound[]) =>
    calls
      .filter((c) => c.url === "https://api.resend.com/emails")
      .map((c) => JSON.parse(c.body) as { to: string[]; subject: string; text: string })

  test("ready, trial ending and payment failed go out once each", async () => {
    const { t, b, box, vars, makeReady } = await customerWithBox("m@example.com", "mail-box", {
      env: mailEnv,
    })
    await makeReady()
    await b.rpc("boxes/stop", { id: box.id })
    await t.advance(20)
    await b.rpc("boxes/start", { id: box.id })
    await t.advance(60)
    expect(mails(t.outbound).map((m) => m.subject)).toEqual(["Your box mail-box is ready"])
    expect(mails(t.outbound)[0]?.to).toEqual(["m@example.com"])

    await t.advance(5.5 * DAY, 6 * 60 * 60)
    const reminder = mails(t.outbound).slice(1)
    expect(reminder).toHaveLength(1)
    expect(reminder[0]?.subject).toBe("Your trial of mail-box ends on 24 December 2026")
    expect(reminder[0]?.text).toContain("€29")
    expect(reminder[0]?.text).toContain("https://app.test.example/billing")

    await t.db.update(customers).set({ stripeCustomerId: "cus_test_1" })
    const failed = await fixture("invoice.payment_failed", { ...vars, event_id: "evt_p1" })
    await t.webhook(failed)
    failed.data.object.attempt_count = 2
    await t.webhook({ ...failed, id: "evt_p2" })
    expect(mails(t.outbound).slice(2)).toHaveLength(1)
  })

  test("a trial reminder that could not be sent is sent later", async () => {
    let down = true
    const { t, subscription } = await customerWithBox("late@example.com", "late", {
      env: mailEnv,
      respond: (c) =>
        down && c.url.includes("resend.com") ? new Response("", { status: 503 }) : undefined,
    })
    await subscription("created")
    const reminded = async () => (await t.db.query.subscriptions.findFirst())?.remindedAt
    await t.advance(5.5 * DAY, 6 * 60 * 60)
    expect(await reminded()).toBeNull()
    down = false
    await t.advance(30 * 60, 60)
    expect(await reminded()).not.toBeNull()
    expect(mails(t.outbound).at(-1)?.subject).toStartWith("Your trial of late ends on")
  })

  test("a failed build is reported, and a broken mail service holds nothing up", async () => {
    const { t, subscription, getBox } = await customerWithBox("n@example.com", "no-luck", {
      env: mailEnv,
      respond: (c) => {
        if (c.url.includes("resend.com")) throw new Error("down")
        return undefined
      },
    })
    t.provider.failNext.create = 8
    await subscription("created")
    await t.advance(40 * 60, 30)
    expect((await getBox()).state).toBe("failed")
    expect(mails(t.outbound).map((m) => m.subject)).toEqual([
      "Your box no-luck needs your attention",
    ])
  })

  test("the public config says whether emails are sent", async () => {
    for (const env of [{}, mailEnv]) {
      const t = await setup({ env })
      const config = await (await t.browser().request("/api/config")).json()
      expect(config).toMatchObject({ emailConfigured: env === mailEnv })
    }
  })
})

describe("operations", () => {
  test("health shows the last pass that worked", async () => {
    const t = await setup()
    const last = async () =>
      ((await (await t.browser().request("/api/healthz")).json()) as { lastCronAt: string })
        .lastCronAt
    await t.advance(5)
    const good = await last()
    t.clock.now += 60_000
    const db = Object.assign(Object.create(t.ctx.db), {
      select: () => {
        throw new Error("no database")
      },
    })
    expect(tick({ ...t.ctx, db })).rejects.toThrow("no database")
    expect(await last()).toBe(good)
  })

  test("the session cookie is sent again when its expiry moves", async () => {
    const t = await setup()
    const b = await t.signUp("cookie@example.com")
    const call = () => b.request("/api/rpc/me", { json: {} })
    expect((await call()).headers.getSetCookie()).toHaveLength(0)
    t.clock.now += 2 * 60 * 60_000
    expect((await call()).headers.getSetCookie()[0]).toContain("Max-Age=")
  })

  test("a blank account name is refused, an address with umlauts is fine", async () => {
    const t = await setup()
    const b = await t.signUp("jürgen@example.com")
    expect((await b.rpc<Me>("me")).user.email).toBe("jürgen@example.com")
    expect(await b.rpcStatus("account/update", { name: "   " })).toBe(400)
  })
})

describe("backups", () => {
  test("every box is backed up daily and goes back to an earlier day", async () => {
    const { t, b, box, makeReady, getBox } = await customerWithBox()
    expect((await getBox()).backups).toBe(false)
    await makeReady()
    expect((await getBox()).backups).toBe(true)
    await t.advance(3 * DAY, 3600)
    expect(t.provider.withBackups.size).toBe(1)
    const backups = await b.rpc<Backup[]>("boxes/backups", { id: box.id })
    expect(backups).toHaveLength(4)
    const input = { id: box.id, backupId: backups[2]?.id, confirmName: box.name }
    expect(await b.rpcStatus("boxes/restore", { ...input, confirmName: "other" })).toBe(400)
    expect(await b.rpcStatus("boxes/restore", { ...input, backupId: "srv_other-0" })).toBe(404)
    const before = await t.db.query.boxes.findFirst({ where: eq(boxes.id, box.id) })
    expect((await b.rpc<Box>("boxes/restore", input)).state).toBe("booting")
    await t.advance(60)
    expect((await getBox()).state).toBe("ready")
    // Same server, same address: devices and links keep working.
    const after = await t.db.query.boxes.findFirst({ where: eq(boxes.id, box.id) })
    expect(after?.providerServerId).toBe(before?.providerServerId as string)
    expect(after?.readyAt).toBe(before?.readyAt as number)
  })

  test("a stopped box starts from its backup, a refused restore leaves the box usable", async () => {
    const { t, b, box, makeReady, getBox } = await customerWithBox()
    await makeReady()
    const [backup] = await b.rpc<Backup[]>("boxes/backups", { id: box.id })
    const input = { id: box.id, backupId: backup?.id, confirmName: box.name }
    t.provider.failNext.restore = 1
    expect(await b.rpcStatus("boxes/restore", input)).toBe(409)
    expect((await getBox()).state).toBe("ready")
    await b.rpc("boxes/stop", { id: box.id })
    await t.advance(20)
    t.provider.failNext.restore = 1
    expect(await b.rpcStatus("boxes/restore", input)).toBe(409)
    expect(await getBox()).toMatchObject({ state: "stopped", desiredState: "stopped" })
    await b.rpc("boxes/restore", input)
    await t.advance(60)
    expect(await getBox()).toMatchObject({ state: "ready", desiredState: "running" })
  })
})
