import { describe, expect, test } from "bun:test"
import {
  BOX_SETTINGS,
  type Box,
  type BoxProgress,
  type Me,
  OpenTicket,
} from "@workspace/cloud-contract"
import { boxes, claimTokens, customers, jobs, sessions, subscriptions } from "@workspace/cloud-db"
import { eq } from "drizzle-orm"
import { decodeJwt, importJWK, jwtVerify } from "jose"
import { FAILED_MESSAGES, TRYING_MESSAGES } from "../src/boxes/state"
import { customerWithBox, fixture, ORIGIN, setup, stripeEnv, TEST_CLAIM_PUBLIC } from "./helpers"

describe("signup to ready box (fake provider)", () => {
  test("the full happy path", async () => {
    const { t, b, box, vars } = await customerWithBox()
    expect(box).toMatchObject({
      name: "flow-box",
      state: "requested",
      host: "flow-box.box.test.example",
      openable: false,
    })
    const { next, boxId, team } = await b.rpc<Me>("me")
    expect(next).toBe("checkout")
    expect(boxId).toBe(box.id)
    expect((await b.rpc<Me>("me")).billing).toMatchObject({ status: "none", configured: true })

    const checkout = await b.rpc<{ url: string }>("billing/checkout", { boxId: box.id })
    expect(checkout.url).toContain("checkout.stripe.com")
    const call = t.outbound.find((c) => c.url.endsWith("/v1/checkout/sessions"))
    const form = new URLSearchParams(call?.body)
    expect(form.get("mode")).toBe("subscription")
    expect(form.get("line_items[0][price]")).toBe("price_test_standard")
    expect(form.get("line_items[0][quantity]")).toBe("1")
    expect(form.get("subscription_data[trial_period_days]")).toBe("7")
    expect(form.get("payment_method_collection")).toBe("always")
    expect(form.get("payment_method_types[0]")).toBe("card")
    expect(form.get("saved_payment_method_options[allow_redisplay_filters][1]")).toBe("limited")
    expect(form.get("client_reference_id")).toBe(box.id)
    expect(form.get("customer")).toBe("cus_test_1")
    expect(form.get("success_url")).toBe(
      `https://app.test.example/api/billing/return?team=${team.id}&box=${box.id}&session_id={CHECKOUT_SESSION_ID}`,
    )
    expect(form.get("cancel_url")).toBe(`https://app.test.example/new?box=${box.id}`)

    // Nothing is provisioned before the webhook, whatever the redirect says.
    await t.advance(10)
    expect((await b.rpc<Box>("boxes/get", { id: box.id })).state).toBe("requested")

    expect(
      (await t.webhook(await fixture("checkout.session.completed", { ...vars, event_id: "evt_1" })))
        .status,
    ).toBe(200)
    const created = await t.webhook(
      await fixture("customer.subscription.created", { ...vars, event_id: "evt_2" }),
    )
    expect(await created.json()).toEqual({ received: true, duplicate: false })

    const me = await b.rpc<Me>("me")
    expect(me.billing.status).toBe("trialing")
    expect(me.billing.trialEndsAt).not.toBeNull()
    expect(me.next).toBe("provisioning")
    // The webhook kicked the reconciler: the box is already provisioning with a server.
    let row = await t.db.query.boxes.findFirst({ where: eq(boxes.id, box.id) })
    expect(row?.state).toBe("provisioning")
    expect(row?.providerServerId).toBeTruthy()
    expect(row?.callbackTokenHash).toMatch(/^[0-9a-f]{64}$/)
    expect(await t.db.select().from(claimTokens)).toHaveLength(1)
    const customer = await t.db.query.customers.findFirst()
    expect(customer).toMatchObject({
      trialUsed: true,
      cardFingerprint: "fp_card_1",
      abuseFlag: false,
    })

    const states = new Set<string>()
    for (let i = 0; i < 20 && row?.state !== "ready"; i++) {
      await t.advance(5)
      row = await t.db.query.boxes.findFirst({ where: eq(boxes.id, box.id) })
      states.add(row?.state ?? "")
    }
    expect([...states]).toEqual(expect.arrayContaining(["booting", "converging", "ready"]))
    expect(t.clock.now - Date.parse(box.createdAt)).toBeLessThan(60_000)

    const progress = await b.rpc<BoxProgress>("boxes/progress", { id: box.id })
    expect(progress.box.state).toBe("ready")
    expect(progress.box.setup.claimed).toBe(true)
    expect(progress.box.version).toBe("0.0.0-fake")
    expect(progress.steps.every((s) => s.status === "done")).toBe(true)
    expect((await b.rpc<Me>("me")).next).toBe("boxes")
    expect((await t.db.query.claimTokens.findFirst())?.usedAt).not.toBeNull()

    const open = await b.rpcStatus("boxes/openUrl", { id: box.id })
    expect(open).toBe(412)

    // Stop and start through the desired state.
    expect((await b.rpc<Box>("boxes/stop", { id: box.id })).desiredState).toBe("stopped")
    await t.advance(10)
    expect((await b.rpc<Box>("boxes/get", { id: box.id })).state).toBe("stopped")
    await b.rpc("boxes/start", { id: box.id })
    await t.advance(30)
    expect((await b.rpc<Box>("boxes/get", { id: box.id })).state).toBe("ready")
  })

  test("with an edge, a box that trusts it opens through a single-use link", async () => {
    const endpointId = "e".repeat(64)
    const t = await setup({
      env: { ...stripeEnv, EDGE_PUBLIC_KEY: "k".repeat(43) },
      respond: (call) =>
        call.url.startsWith("https://box.test.example/boxes/")
          ? Response.json({ endpointId })
          : undefined,
    })
    const b = await t.signUp("open@example.com")
    const box = await b.rpc<Box>("boxes/create", {
      name: "open",
      location: "fsn1",
      size: "standard",
    })
    const set = (values: Partial<typeof boxes.$inferInsert>) =>
      t.db.update(boxes).set(values).where(eq(boxes.id, box.id))

    const certificateFor = async (domain: string) =>
      (await b.request(`/api/edge/host?domain=${domain}`)).status

    // Before the box reported that it knows the edge, there is nothing to open.
    await set({ state: "ready", endpointId: "f".repeat(64) })
    expect(await b.rpcStatus("boxes/openUrl", { id: box.id })).toBe(412)
    expect(await certificateFor("open.box.test.example")).toBe(404)
    await set({ edgeTrusted: true })
    expect(await certificateFor("open.box.test.example")).toBe(200)
    expect(await certificateFor("box.test.example")).toBe(200)
    expect(await certificateFor("other.box.test.example")).toBe(404)
    expect(await certificateFor("open.example.com")).toBe(404)
    expect((await b.rpc<Box>("boxes/get", { id: box.id })).openable).toBe(true)

    const url = new URL((await b.rpc<{ url: string }>("boxes/openUrl", { id: box.id })).url)
    expect(url.origin + url.pathname).toBe("https://open.box.test.example/.edge/open")
    const { payload, protectedHeader } = await jwtVerify(
      url.searchParams.get("ticket") ?? "",
      await importJWK({ kty: "OKP", crv: "Ed25519", x: TEST_CLAIM_PUBLIC }, "EdDSA"),
      { currentDate: new Date(t.clock.now), audience: "open.box.test.example", issuer: ORIGIN },
    )
    expect(protectedHeader.typ).toBe("open-ticket")
    const user = await t.db.query.users.findFirst()
    expect(OpenTicket.parse(payload)).toMatchObject({
      sub: user?.id,
      boxId: box.id,
      endpointId: "f".repeat(64),
      path: "/onboarding",
    })
    expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBe(60)

    const pathOf = async (page?: string, autonomy?: string) => {
      const { url } = await b.rpc<{ url: string }>("boxes/openUrl", {
        id: box.id,
        page,
        autonomy,
      })
      expect(new URL(url).host).toBe("open.box.test.example")
      return decodeJwt(new URL(url).searchParams.get("ticket") ?? "").path
    }
    // Until the setup is done every page leads there; newer boxes have it in their app.
    expect(await pathOf("settings:ai")).toBe("/onboarding")
    await set({ setupInApp: true })
    expect(await pathOf("board")).toBe("/hermes/setup")
    t.env.JOURNEY = "1"
    expect(await pathOf()).toBe("/hermes/setup?intro=seen")
    expect(await pathOf("settings:ai")).toBe("/hermes/setup?intro=seen")

    for (const autonomy of ["cautious", "normal", "full", "off"])
      expect(await pathOf("setup", autonomy)).toBe(`/hermes/setup?intro=seen&autonomy=${autonomy}`)
    for (const autonomy of ["", "root", "full&x=1"])
      expect(await b.rpcStatus("boxes/openUrl", { id: box.id, page: "setup", autonomy })).toBe(400)

    await set({ onboardingComplete: true })
    expect(await pathOf()).toBe("/hermes/")
    expect(await pathOf("settings", "full")).toBe("/hermes/settings")
    expect(await pathOf("setup")).toBe("/hermes/setup?intro=seen")
    expect(await pathOf("settings")).toBe("/hermes/settings")
    expect(await pathOf("update")).toBe("/hermes/settings?section=about")
    for (const section of BOX_SETTINGS)
      expect(await pathOf(`settings:${section}`)).toBe(`/hermes/settings?section=${section}`)

    // Older boxes keep some of it in their console.
    await set({ setupInApp: false })
    expect(await pathOf("setup")).toBe("/onboarding")
    expect(await pathOf("settings:ai")).toBe("/settings/")
    expect(await pathOf("settings:apps")).toBe("/toolkit/")
    expect(await pathOf("settings:bot")).toBe("/hermes/settings?section=bot")

    // Only pages on the list.
    for (const page of [
      "https://evil.example",
      "//evil.example",
      "/hermes/",
      "settings:",
      "settings:x&y=//evil.example",
      "settings:../..",
      "",
    ])
      expect(await b.rpcStatus("boxes/openUrl", { id: box.id, page })).toBe(400)
  })

  test("a webhook delivered twice changes nothing the second time", async () => {
    const { t, vars } = await customerWithBox()
    const event = await fixture("customer.subscription.created", { ...vars, event_id: "evt_dup" })
    expect(await (await t.webhook(event)).json()).toEqual({ received: true, duplicate: false })
    const before = await t.db.select().from(subscriptions)
    t.clock.now += 1000
    expect(await (await t.webhook(event)).json()).toEqual({ received: true, duplicate: true })
    expect(await t.db.select().from(subscriptions)).toEqual(before)
  })

  test("webhooks with a bad signature are rejected", async () => {
    const { t, vars } = await customerWithBox()
    const event = await fixture("customer.subscription.created", { ...vars, event_id: "evt_bad" })
    expect((await t.webhook(event, "whsec_wrong")).status).toBe(400)
    expect(await t.db.select().from(subscriptions)).toHaveLength(0)
  })

  test("subscription deleted stops (suspends) running boxes; past_due shows in billing", async () => {
    const { t, b, box, vars } = await customerWithBox()
    await t.webhook(await fixture("customer.subscription.created", { ...vars, event_id: "evt_a" }))
    await t.advance(60)
    expect((await b.rpc<Box>("boxes/get", { id: box.id })).state).toBe("ready")

    await t.webhook(
      await fixture("customer.subscription.updated", {
        ...vars,
        status: "past_due",
        event_id: "evt_b",
      }),
    )
    await t.webhook(await fixture("invoice.payment_failed", { ...vars, event_id: "evt_c" }))
    expect((await b.rpc<Me>("me")).billing.status).toBe("past_due")
    await t.advance(10)
    expect((await b.rpc<Box>("boxes/get", { id: box.id })).state).toBe("ready")

    await t.webhook(
      await fixture("customer.subscription.deleted", {
        ...vars,
        status: "canceled",
        event_id: "evt_d",
      }),
    )
    await t.advance(10)
    const stopped = await b.rpc<Box>("boxes/get", { id: box.id })
    expect(stopped.state).toBe("suspended")
    const server = await t.provider.get(
      (await t.db.query.boxes.findFirst())?.providerServerId ?? "",
    )
    expect(server?.status).toBe("off")
    expect((await b.rpc<Me>("me")).billing.status).toBe("canceled")
  })

  test("a card that already had a trial gets no second one", async () => {
    const { t, vars } = await customerWithBox("first@example.com", "first-box")
    await t.db.update(customers).set({ stripeCustomerId: "cus_test_1" })
    await t.webhook(await fixture("customer.subscription.created", { ...vars, event_id: "evt_1" }))
    const second = await t.signUp("second@example.com")
    const box2 = await second.rpc<Box>("boxes/create", {
      name: "second-box",
      location: "hel1",
      size: "standard",
    })
    const c2 = (await t.db.select().from(customers)).find((c) => c.stripeCustomerId === null)
    await t.db
      .update(customers)
      .set({ stripeCustomerId: "cus_test_2" })
      .where(eq(customers.id, c2?.id ?? ""))
    await t.webhook(
      await fixture("customer.subscription.created", {
        ...vars,
        customer: "cus_test_2",
        subscription: "sub_test_2",
        box_id: box2.id,
        customer_id: c2?.id ?? "",
        event_id: "evt_2",
      }),
    )
    const flagged = await t.db.query.customers.findFirst({ where: eq(customers.id, c2?.id ?? "") })
    expect(flagged).toMatchObject({ abuseFlag: true, cardFingerprint: "fp_card_1" })
    // The trial is canceled before it can charge the card, and nothing is built.
    expect(t.stripe.subscriptions.get("sub_test_2")?.status).toBe("canceled")
    await t.advance(30)
    expect((await second.rpc<Box>("boxes/get", { id: box2.id })).state).toBe("requested")
    const me = await second.rpc<Me>("me")
    expect(me.billing).toMatchObject({ trialRefused: true, trialAvailable: false })
    expect(me.next).toBe("checkout")
    // They can still subscribe, without a trial.
    await second.rpc("billing/checkout", { boxId: box2.id })
    const call = t.outbound.findLast((c) => c.url.endsWith("/v1/checkout/sessions"))
    expect(call?.body).not.toContain("trial_period_days")
    // The first customer keeps the trial, also when it is read again.
    await t.webhook(await fixture("customer.subscription.updated", { ...vars, event_id: "evt_3" }))
    expect(t.stripe.subscriptions.get("sub_test_1")?.status).toBe("trialing")
  })

  test("a build retries eight times, then fails with a readable error; retry recovers", async () => {
    const { t, b, box, vars } = await customerWithBox()
    t.provider.failNext.create = 8
    await t.webhook(await fixture("customer.subscription.created", { ...vars, event_id: "evt_f" }))
    const trying = await b.rpc<Box>("boxes/get", { id: box.id })
    expect(trying).toMatchObject({ state: "provisioning", error: TRYING_MESSAGES.create })
    await t.advance(40 * 60, 30)
    const failed = await b.rpc<Box>("boxes/get", { id: box.id })
    expect(failed.state).toBe("failed")
    expect(failed.error).toBe(FAILED_MESSAGES.create)
    const job = await t.db.query.jobs.findFirst({ where: eq(jobs.boxId, box.id) })
    expect(job).toMatchObject({ attempts: 8, outcome: "failed" })
    expect(job?.lastError).toContain("injected")

    const retried = await b.rpc<Box>("boxes/retry", { id: box.id })
    expect(retried.state).toBe("requested")
    await t.advance(60)
    expect((await b.rpc<Box>("boxes/get", { id: box.id })).state).toBe("ready")
  })

  test("deleting a box destroys the server and frees the name", async () => {
    const { t, b, box, vars } = await customerWithBox()
    await t.webhook(await fixture("customer.subscription.created", { ...vars, event_id: "evt_x" }))
    await t.advance(60)
    expect(await b.rpcStatus("boxes/delete", { id: box.id, confirmName: "wrong" })).toBe(400)
    await b.rpc("boxes/delete", { id: box.id, confirmName: "flow-box" })
    await t.advance(10)
    const row = await t.db.query.boxes.findFirst({ where: eq(boxes.id, box.id) })
    expect(row?.state).toBe("deleted")
    expect(await t.provider.listByLabel({})).toHaveLength(0)
    expect(await b.rpc<Box[]>("boxes/list")).toHaveLength(0)
    expect(await b.rpc("boxes/checkName", { name: "flow-box" })).toMatchObject({ available: true })
  })

  test("the janitor deletes servers without a registry row", async () => {
    const t = await setup()
    await t.provider.create({
      boxId: "box_ghost",
      name: "ghost",
      location: "fsn1",
      size: "standard",
      userData: "",
    })
    await t.advance(5)
    expect(await t.provider.listByLabel({})).toHaveLength(0)
  })
})

describe("boxes", () => {
  test("checkName validates, reports conflicts and suggests a free name", async () => {
    const { t, b } = await customerWithBox()
    // The name of the own unpaid box can be used again.
    expect(await b.rpc("boxes/checkName", { name: "flow-box" })).toMatchObject({ available: true })
    const other = await t.signUp("other@example.com")
    expect(await other.rpc("boxes/checkName", { name: "flow-box" })).toEqual({
      available: false,
      reason: "This name is taken.",
      suggestion: "flow-box-2",
    })
    for (const name of ["www", "login", "auth", "account", "xn--bcher-kva"])
      expect(await b.rpc("boxes/checkName", { name })).toMatchObject({
        available: false,
        reason: "This name is reserved.",
      })
    expect(await b.rpc("boxes/checkName", { name: "-bad" })).toMatchObject({
      available: false,
      suggestion: null,
    })
    expect(await b.rpc("boxes/checkName", { name: "free-name" })).toMatchObject({ available: true })
    expect(
      await other.rpcStatus("boxes/create", {
        name: "flow-box",
        location: "fsn1",
        size: "standard",
      }),
    ).toBe(409)
  })

  test("creating again before checkout updates the unpaid box", async () => {
    const { b, box } = await customerWithBox()
    const again = await b.rpc<Box>("boxes/create", {
      name: "renamed",
      location: "hel1",
      size: "standard",
    })
    expect(again.id).toBe(box.id)
    expect(again).toMatchObject({ name: "renamed", location: "hel1" })
    expect(await b.rpc<Box[]>("boxes/list")).toHaveLength(1)
    expect(
      await b.rpcStatus("boxes/create", { name: "lite-box", location: "hel1", size: "lite" }),
    ).toBe(400)
  })

  test("checkout without Stripe configuration fails clearly", async () => {
    const t = await setup()
    const b = await t.signUp("nostripe@example.com")
    const box = await b.rpc<Box>("boxes/create", {
      name: "no-stripe",
      location: "fsn1",
      size: "standard",
    })
    type RpcFailure = { status: number; data: { json: { message: string } } }
    const err = (await b.rpc("billing/checkout", { boxId: box.id }).catch((e) => e)) as RpcFailure
    expect(err.status).toBe(412)
    expect(err.data.json.message).toContain("Billing is not configured")
    expect((await b.rpc<Me>("me")).billing.configured).toBe(false)
  })

  test("one box during the trial; the next checkout after it has no trial", async () => {
    const { t, b, vars } = await customerWithBox()
    await t.webhook(await fixture("customer.subscription.created", { ...vars, event_id: "evt_t" }))
    const input = { name: "second", location: "fsn1", size: "standard" }
    expect(await b.rpcStatus("boxes/create", input)).toBe(412)
    await t.db.update(subscriptions).set({ status: "active" })
    const box2 = await b.rpc<Box>("boxes/create", {
      name: "second",
      location: "fsn1",
      size: "standard",
    })
    await b.rpc("billing/checkout", { boxId: box2.id })
    const call = t.outbound.findLast((c) => c.url.endsWith("/v1/checkout/sessions"))
    expect(new URLSearchParams(call?.body).has("subscription_data[trial_period_days]")).toBe(false)
  })
})

describe("box callback", () => {
  test("needs the per-box bearer token and the documented fields", async () => {
    const { t, b, box, vars } = await customerWithBox()
    await t.webhook(await fixture("customer.subscription.created", { ...vars, event_id: "evt_cb" }))
    const token = "known-callback-token"
    const { sha256Hex } = await import("../src/lib/crypto")
    await t.db
      .update(boxes)
      .set({ callbackTokenHash: await sha256Hex(token), state: "booting" })
      .where(eq(boxes.id, box.id))
    const send = (auth: string, body: object) =>
      t.app.request(
        "https://app.test.example/api/box/callback",
        {
          method: "POST",
          headers: { authorization: auth, "content-type": "application/json" },
          body: JSON.stringify(body),
        },
        t.env,
      )
    const body = {
      box_id: box.id,
      version: "1.2.3",
      healthy: true,
      onboarding_complete: false,
      endpoint_id: "ep1",
    }
    expect((await send("Bearer wrong", body)).status).toBe(401)
    expect((await send(`Bearer ${token}`, { ...body, box_id: "box_other" })).status).toBe(401)
    expect((await send(`Bearer ${token}`, { ...body, healthy: "yes" })).status).toBe(400)
    const step = { box_id: box.id, step: "Hermes v0.23.4 (takes a few minutes)" }
    expect((await send("Bearer wrong", step)).status).toBe(401)
    expect((await send(`Bearer ${token}`, { ...step, step: "<b>" })).status).toBe(400)
    expect((await send(`Bearer ${token}`, step)).status).toBe(200)
    const progress = await b.rpc<BoxProgress>("boxes/progress", { id: box.id })
    expect(progress.installing).toBe("Ace, your assistant")
    expect(progress.steps.find((s) => s.id === "install")?.status).toBe("running")
    expect((await send(`Bearer ${token}`, body)).status).toBe(200)
    // A late step does not take the box back into the build.
    expect((await send(`Bearer ${token}`, step)).status).toBe(200)
    const row = await t.db.query.boxes.findFirst({ where: eq(boxes.id, box.id) })
    expect(row).toMatchObject({
      state: "ready",
      version: "1.2.3",
      endpointId: "ep1",
      setupClaimed: true,
    })
    expect(row?.lastSeenAt).toBe(t.clock.now)
  })
})

describe("account", () => {
  test("sessions can be listed and revoked", async () => {
    const t = await setup()
    const a = await t.signUp("acc@example.com")
    const other = t.browser()
    // Second session through a direct insert is simpler than a second passkey ceremony.
    const user = await t.db.query.users.findFirst()
    const { createSession } = await import("../src/auth/session")
    const token = await createSession(t.ctx, user?.id ?? "", "Other device")
    other.jar.set("__Host-ab_session", token)
    const list = await a.rpc<{ id: string; current: boolean }[]>("account/sessions")
    expect(list).toHaveLength(2)
    expect(list.filter((s) => s.current)).toHaveLength(1)
    await a.rpc("account/revokeOtherSessions")
    expect(await other.rpcStatus("me")).toBe(401)
    expect(await a.rpcStatus("me")).toBe(200)
  })

  test("deleting the account cancels billing, schedules box deletion and removes personal data", async () => {
    const { t, b, box, vars } = await customerWithBox("gone@example.com")
    await t.webhook(
      await fixture("customer.subscription.created", { ...vars, event_id: "evt_del" }),
    )
    expect(await b.rpcStatus("account/delete", { confirmEmail: "other@example.com" })).toBe(400)
    await b.rpc("account/delete", { confirmEmail: "gone@example.com" })
    expect(
      t.outbound.some(
        (c) => c.method === "DELETE" && c.url.endsWith("/v1/subscriptions/sub_test_1"),
      ),
    ).toBe(true)
    expect(await t.db.select().from(sessions)).toHaveLength(0)
    const user = await t.db.query.users.findFirst()
    expect(user?.email).not.toContain("gone@")
    expect((await t.db.query.boxes.findFirst({ where: eq(boxes.id, box.id) }))?.desiredState).toBe(
      "deleted",
    )
    await t.advance(10)
    expect((await t.db.query.boxes.findFirst({ where: eq(boxes.id, box.id) }))?.state).toBe(
      "deleted",
    )
    expect(await b.rpcStatus("me")).toBe(401)
  })
})
