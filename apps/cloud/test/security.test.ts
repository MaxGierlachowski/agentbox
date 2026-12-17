import { describe, expect, test } from "bun:test"
import type { Box } from "@workspace/cloud-contract"
import { customers, jobs, passkeys, sessions, subscriptions } from "@workspace/cloud-db"
import { eq } from "drizzle-orm"
import { createApp } from "../src/app"
import { tick } from "../src/boxes/reconcile"
import { buildCloudInit } from "../src/provider/cloud-init"
import { fixture, ORIGIN, setup, stripeEnv } from "./helpers"

const mailEnv = { RESEND_API_KEY: "re_test_only", MAIL_FROM: "Agentbox <hello@test.example>" }

const stripeResponses = (call: { url: string; method: string }) => {
  if (!call.url.startsWith("https://api.stripe.com")) return undefined
  if (call.url.endsWith("/v1/customers")) return Response.json({ id: "cus_test_1" })
  if (call.url.endsWith("/v1/checkout/sessions"))
    return Response.json({ id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1" })
  if (call.url.includes("/v1/payment_methods/"))
    return Response.json({ card: { fingerprint: "fp_card_1" } })
  return Response.json({})
}

async function boxWithCustomer() {
  const t = await setup({ env: stripeEnv, respond: stripeResponses })
  const b = await t.signUp("sec@example.com")
  const box = await b.rpc<Box>("boxes/create", {
    name: "sec-box",
    location: "fsn1",
    size: "standard",
  })
  const customer = await t.db.query.customers.findFirst()
  await t.db.update(customers).set({ stripeCustomerId: "cus_test_1" })
  const vars = {
    customer: "cus_test_1",
    subscription: "sub_test_1",
    box_id: box.id,
    customer_id: customer?.id ?? "",
    status: "trialing",
    trial_end: Math.floor(t.clock.now / 1000) + 7 * 86400,
    period_end: Math.floor(t.clock.now / 1000) + 7 * 86400,
  }
  return { t, b, box, vars }
}

describe("CSRF", () => {
  test("OPTIONS, PUT and friends cannot run procedures without the panel origin", async () => {
    const t = await setup()
    const a = await t.signUp("csrf@example.com")
    const box = await a.rpc<Box>("boxes/create", {
      name: "csrf-box",
      location: "fsn1",
      size: "standard",
    })
    const cookie = [...a.jar].map(([k, v]) => `${k}=${v}`).join("; ")
    for (const method of ["OPTIONS", "PUT", "PATCH", "DELETE"]) {
      const res = await t.app.request(
        `${ORIGIN}/api/rpc/boxes/delete`,
        {
          method,
          headers: { cookie, "content-type": "application/json" },
          body: JSON.stringify({ json: { id: box.id, confirmName: "csrf-box" } }),
        },
        t.env,
      )
      expect({ method, status: res.status }).toEqual({ method, status: 403 })
    }
    // Even from the panel origin, procedures answer only GET and POST.
    const put = await a.request("/api/rpc/boxes/delete", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ json: { id: box.id, confirmName: "csrf-box" } }),
    })
    expect(put.status).toBe(405)
    expect((await a.rpc<Box[]>("boxes/list")).map((b) => b.id)).toEqual([box.id])
  })

  test("GET procedures never change state", async () => {
    const t = await setup()
    const a = await t.signUp("get@example.com")
    const box = await a.rpc<Box>("boxes/create", {
      name: "get-box",
      location: "fsn1",
      size: "standard",
    })
    const data = encodeURIComponent(
      JSON.stringify({ json: { id: box.id, confirmName: "get-box" } }),
    )
    const res = await a.request(`/api/rpc/boxes/delete?data=${data}`)
    expect(res.status).toBe(405)
    expect(await a.rpc<Box[]>("boxes/list")).toHaveLength(1)
  })
})

describe("Stripe webhooks", () => {
  test("two concurrent deliveries of one event are processed once", async () => {
    const { t, vars } = await boxWithCustomer()
    const event = await fixture("customer.subscription.created", { ...vars, event_id: "evt_race" })
    const results = await Promise.all([t.webhook(event), t.webhook(event)])
    const bodies = (await Promise.all(results.map((r) => r.json()))) as { duplicate: boolean }[]
    expect(bodies.map((b) => b.duplicate).sort()).toEqual([false, true])
  })

  test("an older event delivered late does not overwrite a newer status", async () => {
    const { t, vars } = await boxWithCustomer()
    const created = Math.floor(t.clock.now / 1000)
    const canceled = await fixture("customer.subscription.deleted", {
      ...vars,
      event_id: "evt_new",
    })
    const trialing = await fixture("customer.subscription.updated", {
      ...vars,
      event_id: "evt_old",
    })
    await t.webhook({ ...canceled, created: created + 60 })
    await t.webhook({ ...trialing, created })
    const sub = await t.db.query.subscriptions.findFirst()
    expect(sub?.status).toBe("canceled")
  })

  test("a second live subscription for the same box is canceled, the box keeps running", async () => {
    const { t, b, box, vars } = await boxWithCustomer()
    await t.webhook(await fixture("customer.subscription.created", { ...vars, event_id: "evt_1" }))
    await t.advance(60)
    expect((await b.rpc<Box>("boxes/get", { id: box.id })).state).toBe("ready")
    await t.webhook(
      await fixture("customer.subscription.created", {
        ...vars,
        subscription: "sub_test_dup",
        event_id: "evt_2",
      }),
    )
    const dup = await t.db.query.subscriptions.findFirst({
      where: eq(subscriptions.id, "sub_test_dup"),
    })
    expect(dup).toMatchObject({ status: "canceled", boxId: null })
    expect(
      t.outbound.some(
        (c) => c.method === "DELETE" && c.url.endsWith("/v1/subscriptions/sub_test_dup"),
      ),
    ).toBe(true)
    await t.advance(30)
    expect((await b.rpc<Box>("boxes/get", { id: box.id })).state).toBe("ready")
  })
})

describe("reconciler", () => {
  test("overlapping ticks create one job and one server per box", async () => {
    const { t, box, vars } = await boxWithCustomer()
    // Subscription row without the webhook's own reconcile pass.
    await t.db.insert(subscriptions).values({
      id: vars.subscription,
      customerId: vars.customer_id,
      boxId: box.id,
      status: "trialing",
      statusChangedAt: t.clock.now,
      updatedAt: t.clock.now,
    })
    await Promise.all([tick(t.ctx), tick(t.ctx), tick(t.ctx)])
    await Promise.all([tick(t.ctx), tick(t.ctx)])
    const created = await t.db.select().from(jobs).where(eq(jobs.kind, "create"))
    expect(created).toHaveLength(1)
    expect(await t.provider.listByLabel({})).toHaveLength(1)
  })
})

describe("account pre-hijacking", () => {
  test("proving the email by link removes passkeys and sessions a stranger set up", async () => {
    const t = await setup({ env: mailEnv })
    // The attacker signs up with the victim's address (unverified) and keeps a passkey.
    const attacker = await t.signUp("victim@example.com")
    expect(await attacker.rpcStatus("me")).toBe(200)
    // The victim signs in with an email link in their own (signed-out) browser.
    const victim = t.browser("198.51.100.7")
    await victim.request("/api/auth/magic/request", { json: { email: "victim@example.com" } })
    const mail = t.outbound.findLast((c) => c.url.includes("resend"))
    const token = /token=([A-Za-z0-9_-]+)/.exec(mail?.body ?? "")?.[1]
    const res = await victim.request(`/api/auth/magic/verify?token=${token}`)
    expect(res.headers.get("location")).toBe("/")
    expect(await victim.rpcStatus("me")).toBe(200)
    expect(await attacker.rpcStatus("me")).toBe(401)
    expect(await t.db.select().from(passkeys)).toHaveLength(0)
    expect(await t.db.select().from(sessions)).toHaveLength(1)
  })

  test("verifying the email from the signed-in browser keeps the passkey", async () => {
    const t = await setup({ env: mailEnv })
    const owner = await t.signUp("own@example.com")
    await owner.request("/api/auth/magic/request", { json: { email: "own@example.com" } })
    const mail = t.outbound.findLast((c) => c.url.includes("resend"))
    const token = /token=([A-Za-z0-9_-]+)/.exec(mail?.body ?? "")?.[1]
    await owner.request(`/api/auth/magic/verify?token=${token}`)
    expect(await t.db.select().from(passkeys)).toHaveLength(1)
    expect((await owner.rpc<{ user: { emailVerified: boolean } }>("me")).user.emailVerified).toBe(
      true,
    )
  })
})

describe("panel responses", () => {
  const assets = {
    async fetch(request: Request) {
      const path = new URL(request.url).pathname
      if (path === "/404")
        return new Response("<!doctype html><title>Not found</title>", {
          headers: { "content-type": "text/html" },
        })
      return new Response("missing", { status: 404 })
    },
  }

  test("an unknown page is the 404 page with security headers", async () => {
    const t = await setup()
    const res = await t.app.request(
      `${ORIGIN}/does-not-exist`,
      { headers: { accept: "text/html" } },
      { ...t.env, ASSETS: assets },
    )
    expect(res.status).toBe(404)
    expect(await res.text()).toContain("Not found")
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'")
    expect(res.headers.get("strict-transport-security")).toContain("max-age=63072000")
    expect(res.headers.get("x-content-type-options")).toBe("nosniff")
    expect(res.headers.get("x-frame-options")).toBe("DENY")
  })

  test("the framework's internal not-found route is not served", async () => {
    const t = await setup()
    const res = await t.app.request(`${ORIGIN}/_not-found`, {}, { ...t.env, ASSETS: assets })
    expect(res.status).toBe(404)
    expect(res.headers.get("content-security-policy")).toBeTruthy()
  })
})

describe("API additions", () => {
  test("public config names the box domain", async () => {
    const t = await setup()
    const res = await t.browser().request("/api/config")
    expect(((await res.json()) as { boxDomain: string }).boxDomain).toBe("box.test.example")
  })

  test("session probe answers 200 signed in and signed out", async () => {
    const t = await setup()
    const out = await t.browser().request("/api/auth/session")
    expect(out.status).toBe(200)
    expect(await out.json()).toEqual({ signedIn: false })
    const b = await t.signUp("probe@example.com")
    const res = await b.request("/api/auth/session")
    expect(await res.json()).toEqual({ signedIn: true })
    expect(res.headers.get("cache-control")).toBe("no-store")
  })

  test("the dev trial route does not exist in production", async () => {
    const t = await setup()
    const b = await t.signUp("prod@example.com")
    const box = await b.rpc<Box>("boxes/create", {
      name: "prod-box",
      location: "fsn1",
      size: "standard",
    })
    const res = await b.request("/api/dev/start-trial", { json: { boxId: box.id } })
    expect(res.status).toBe(404)
    expect(await t.db.select().from(subscriptions)).toHaveLength(0)
  })

  test("the dev trial route starts a trial for the caller's own box in development", async () => {
    const t = await setup({ env: { ENVIRONMENT: "development" } })
    const b = await t.signUp("dev@example.com")
    const other = await t.signUp("other@example.com")
    const box = await b.rpc<Box>("boxes/create", {
      name: "dev-box",
      location: "fsn1",
      size: "standard",
    })
    expect((await other.request("/api/dev/start-trial", { json: { boxId: box.id } })).status).toBe(
      404,
    )
    expect((await b.request("/api/dev/start-trial", { json: {} })).status).toBe(400)
    const res = await b.request("/api/dev/start-trial", { json: { boxId: box.id } })
    expect(res.status).toBe(200)
    expect(await t.db.query.subscriptions.findFirst()).toMatchObject({
      boxId: box.id,
      status: "trialing",
    })
    expect(
      (await t.db.query.customers.findFirst({ where: eq(customers.trialUsed, true) }))?.id,
    ).toBeTruthy()
    await t.advance(60)
    expect((await b.rpc<Box>("boxes/get", { id: box.id })).state).toBe("ready")
  })

  test("the dev trial route needs a session and the panel origin", async () => {
    const t = await setup({ env: { ENVIRONMENT: "development" } })
    expect(
      (await t.browser().request("/api/dev/start-trial", { json: { boxId: "x" } })).status,
    ).toBe(401)
    const res = await createApp().request(
      "http://localhost/api/dev/start-trial",
      { method: "POST", headers: { origin: "https://evil.example" }, body: "{}" },
      t.env,
    )
    expect(res.status).toBe(403)
  })
})

describe("cloud-init", () => {
  test("cloud.toml is readable by the agentbox group only, after the group exists", () => {
    const yaml = buildCloudInit({
      boxId: "box_1",
      appUrl: "https://app.test.example",
      claimToken: "a.b.c",
      claimPublicKey: "PdPA3OMak6K7sQFtXYwHtcZ0Ln0dWBLMNvFaB0upYQg",
      callbackToken: "tok",
      edgeEndpointId: "",
      edgePublicKey: "",
    })
    const toml = yaml.slice(yaml.indexOf("path: /etc/agentbox/cloud.toml"))
    expect(toml).toMatch(
      /^path: \/etc\/agentbox\/cloud\.toml\n\s+owner: root:agentbox\n\s+permissions: "0640"/,
    )
    // write_files runs before users exist: the service user is created first in bootcmd.
    expect(yaml).toContain("bootcmd:")
    expect(yaml.indexOf("bootcmd:")).toBeLessThan(yaml.indexOf("write_files:"))
    expect(yaml).toMatch(/useradd --uid 10001 --create-home --shell \/bin\/bash agentbox/)
  })
})
