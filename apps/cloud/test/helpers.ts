import type { Box } from "@workspace/cloud-contract"
import { createTestDb } from "@workspace/cloud-db/testing"
import { createApp } from "../src/app"
import { createMockIdp, type MockIdp } from "../src/auth/mock-idp"
import { signStripePayload } from "../src/billing/stripe"
import { tick } from "../src/boxes/reconcile"
import { loadClaimKey } from "../src/claim"
import { type AppOptions, type Ctx, createCtx } from "../src/ctx"
import type { Env } from "../src/env"
import type { Backends } from "../src/provider/backends"
import { FakeProvider } from "../src/provider/fake"

/** Test-only Ed25519 key. Never used anywhere else. */
export const TEST_CLAIM_JWK =
  '{"crv":"Ed25519","d":"314HObT_59k7EH3MbBdk9OZY-J2G30-jYIFl1ZtO-Ug","kty":"OKP","x":"PdPA3OMak6K7sQFtXYwHtcZ0Ln0dWBLMNvFaB0upYQg"}'
export const TEST_CLAIM_PUBLIC = "PdPA3OMak6K7sQFtXYwHtcZ0Ln0dWBLMNvFaB0upYQg"
export const ORIGIN = "https://app.test.example"
export const WEBHOOK_SECRET = "whsec_test_only"
export const START = Date.UTC(2026, 11, 17, 12, 0, 0)

/** The fake Logto tenant of the tests (an in-process mock IdP, see src/auth/mock-idp.ts). */
export const LOGTO_ENDPOINT = "https://id.test.example"
export const LOGTO_WEBHOOK_SECRET = "logto_whsec_test_only"
export const logtoEnv: Partial<Env> = {
  LOGTO_ENDPOINT,
  LOGTO_APP_ID: "test-app",
  LOGTO_APP_SECRET: "test-app-secret",
  LOGTO_M2M_APP_ID: "test-m2m",
  LOGTO_M2M_APP_SECRET: "test-m2m-secret",
  LOGTO_WEBHOOK_SECRET,
}

export interface SignInOptions {
  mode?: "signIn" | "signUp"
  name?: string
  /** Logto user id; defaults to one derived from the email. */
  sub?: string
  next?: string
  /** Logto answers with this OAuth error instead of a code. */
  error?: string
}

export interface Outbound {
  url: string
  method: string
  body: string
}

type StripeObject = Record<string, unknown>

const STRIPE_API = "https://api.stripe.com/v1"

/** Flat form fields as Stripe reads them: booleans, and an empty value unsets. */
const parseForm = (body: string) =>
  Object.fromEntries(
    [...new URLSearchParams(body)].map(([k, v]) => [
      k,
      v === "" ? null : v === "true" || v === "false" ? v === "true" : v,
    ]),
  )

/**
 * Just enough Stripe. A webhook helper call stores its subscription here, so reading it back gives
 * the last delivered state; tests change `subscriptions` to move Stripe ahead of the webhooks.
 */
function createFakeStripe() {
  const subscriptions = new Map<string, StripeObject>()
  /** Paid payment intents per invoice. */
  const payments = new Map<string, string[]>()
  const refunded: string[] = []
  /** The open invoice per subscription. Paying it makes the subscription active. */
  const openInvoices = new Map<string, string>()
  /** Cards that get declined. */
  const declined = new Set<string>()
  /** Checkouts. Set `status: "complete"` and `subscription` to pay one. */
  const sessions = new Map<string, StripeObject>()
  /** The card a customer chose in the portal. */
  const customer: StripeObject = { id: "cus_test_1" }
  /** Active promotion codes by their code. */
  const promotionCodes = new Map<string, StripeObject>()
  let customers = 0
  const gone = () =>
    Response.json({ error: { code: "resource_missing", type: "invalid_request" } }, { status: 404 })

  /** Lists by resource, newest first; tests fill them. Answered in pages of two. */
  const lists: Record<string, StripeObject[]> = { charges: [], invoices: [], subscriptions: [] }

  const handle = ({ url, method, body }: Outbound): Response | undefined => {
    if (!url.startsWith(STRIPE_API)) return undefined
    const { pathname, searchParams } = new URL(url)
    const [, , resource, id = ""] = pathname.split("/")
    if (method === "GET" && searchParams.has("customer")) {
      const all = lists[resource ?? ""] ?? []
      const start = all.findIndex((o) => o.id === searchParams.get("starting_after")) + 1
      return Response.json({ data: all.slice(start, start + 2), has_more: all.length > start + 2 })
    }
    if (resource === "promotion_codes") {
      const code = promotionCodes.get(searchParams.get("code")?.toUpperCase() ?? "")
      return Response.json({ data: code ? [code] : [] })
    }
    if (resource === "subscriptions") {
      const sub = subscriptions.get(id)
      if (!sub || (method === "DELETE" && sub.status === "canceled")) return gone()
      if (method === "DELETE") sub.status = "canceled"
      if (method === "POST") Object.assign(sub, parseForm(body))
      return Response.json(sub)
    }
    if (resource === "customers" && method === "POST")
      return Response.json({ id: `cus_test_${++customers}` })
    if (resource === "customers") return Response.json(customer)
    if (resource === "payment_methods") return Response.json({ card: { fingerprint: "fp_card_1" } })
    if (resource === "invoices") {
      if (method === "GET") {
        const invoice = openInvoices.get(searchParams.get("subscription") ?? "")
        return Response.json({ data: invoice ? [{ id: invoice }] : [] })
      }
      const [subId = ""] = [...openInvoices].find(([, invoice]) => invoice === id) ?? []
      if (declined.has(String(parseForm(body).payment_method)))
        return Response.json({ error: { code: "card_declined" } }, { status: 402 })
      openInvoices.delete(subId)
      Object.assign(subscriptions.get(subId) ?? {}, { status: "active" })
      return Response.json({ id, status: "paid" })
    }
    if (resource === "invoice_payments") {
      const paid = payments.get(searchParams.get("invoice") ?? "") ?? []
      return Response.json({ data: paid.map((pi) => ({ payment: { payment_intent: pi } })) })
    }
    if (resource === "refunds") {
      const pi = new URLSearchParams(body).get("payment_intent") ?? ""
      if (refunded.includes(pi))
        return Response.json({ error: { code: "charge_already_refunded" } }, { status: 400 })
      refunded.push(pi)
      return Response.json({})
    }
    if (pathname === "/v1/checkout/sessions") {
      const id = `cs_test_${sessions.size + 1}`
      const session = { id, status: "open", url: `https://checkout.stripe.com/c/pay/${id}` }
      sessions.set(id, session)
      return Response.json(session)
    }
    const [, sessionId = "", expire] = pathname.match(/sessions\/(cs_test_\d+)(\/expire)?$/) ?? []
    const session = sessions.get(sessionId)
    if (session) {
      if (expire && session.status !== "open") return Response.json({ error: {} }, { status: 400 })
      if (expire) session.status = "expired"
      return Response.json(session)
    }
    if (pathname === "/v1/billing_portal/sessions")
      return Response.json({ url: "https://billing.stripe.com/p/session/test" })
    return Response.json({})
  }
  return {
    lists,
    subscriptions,
    sessions,
    customer,
    payments,
    refunded,
    openInvoices,
    promotionCodes,
    declined,
    handle,
  }
}

export interface TestOptions {
  env?: Partial<Env>
  /** Answers outbound calls before the fake Stripe; default 200 `{}`. Logto calls go to the mock IdP. */
  respond?: (call: Outbound) => Response | undefined
  /** false: no Logto configuration at all. */
  logto?: boolean
  /** Next to the default backend "fake". List them in `env.BACKENDS` as well. */
  backends?: (ctx: Ctx) => Backends
}

export async function setup(options: TestOptions = {}) {
  const { d1, db } = createTestDb()
  const clock = { now: START }
  const now = () => clock.now
  const outbound: Outbound[] = []
  const stripe = createFakeStripe()
  const idp: MockIdp = await createMockIdp({
    endpoint: LOGTO_ENDPOINT,
    clientId: "test-app",
    clientSecret: "test-app-secret",
    m2m: { id: "test-m2m", secret: "test-m2m-secret" },
    now,
  })
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const fromIdp = await idp.handle(new Request(input, init))
    const call = {
      url: String(input instanceof Request ? input.url : input),
      method: init?.method ?? "GET",
      body: init?.body ? String(init.body) : "",
    }
    outbound.push(call)
    if (fromIdp) return fromIdp
    return options.respond?.(call) ?? stripe.handle(call) ?? Response.json({})
  }
  let provider: FakeProvider | null = null
  const claimKey = await loadClaimKey(TEST_CLAIM_JWK)
  const opts: AppOptions = {
    now,
    fetch,
    claimKey,
    sleep: async () => {},
    backends: (ctx: Ctx): Backends => {
      provider ??= new FakeProvider(ctx.db, now)
      return new Map([["fake", provider], ...(options.backends?.(ctx) ?? [])])
    },
  }
  const env: Env = {
    DB: d1 as never,
    APP_URL: ORIGIN,
    BOX_DOMAIN: "box.test.example",
    BACKENDS: "fake",
    ENVIRONMENT: "production",
    ...(options.logto === false ? {} : logtoEnv),
    ...options.env,
  }
  const app = createApp(opts)
  const ctx = createCtx(env, opts)
  ctx.backends()

  /** A browser with its own cookie jar. */
  const browser = (ip = "203.0.113.1") => {
    const jar = new Map<string, string>()
    const request = async (path: string, init: RequestInit & { json?: unknown } = {}) => {
      const headers = new Headers(init.headers)
      const method = init.method ?? (init.json !== undefined ? "POST" : "GET")
      if (method !== "GET" && !headers.has("origin")) headers.set("origin", ORIGIN)
      headers.set("cf-connecting-ip", ip)
      headers.set("user-agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)")
      if (jar.size) headers.set("cookie", [...jar].map(([k, v]) => `${k}=${v}`).join("; "))
      let body = init.body
      if (init.json !== undefined) {
        headers.set("content-type", "application/json")
        body = JSON.stringify(init.json)
      }
      const res = await app.request(`${ORIGIN}${path}`, { ...init, method, headers, body }, env)
      for (const cookie of res.headers.getSetCookie()) {
        const [pair] = cookie.split(";")
        const [name, ...rest] = (pair ?? "").split("=")
        const value = rest.join("=")
        if (!name) continue
        if (!value || /max-age=0/i.test(cookie)) jar.delete(name)
        else jar.set(name, value)
      }
      return res
    }
    /** oRPC call: POST JSON `{ json: input }`, returns the parsed output or throws with status. */
    const rpc = async <T = unknown>(path: string, input?: unknown): Promise<T> => {
      const res = await request(`/api/rpc/${path}`, {
        json: input === undefined ? {} : { json: input },
      })
      const data = (await res.json()) as { json?: unknown }
      if (!res.ok)
        throw Object.assign(new Error(`rpc ${path} ${res.status}`), { status: res.status, data })
      return data.json as T
    }
    const rpcStatus = async (path: string, input?: unknown) => {
      try {
        await rpc(path, input)
        return 200
      } catch (err) {
        return (err as { status: number }).status
      }
    }
    return { jar, request, rpc, rpcStatus }
  }

  /**
   * The whole sign in: `/api/auth/sign-in` → mock Logto (user from the email) → callback.
   * Returns each hop so tests can tamper with them.
   */
  const signInFlow = async (
    b: ReturnType<typeof browser>,
    email: string,
    opts: SignInOptions = {},
  ) => {
    const query = new URLSearchParams({ mode: opts.mode ?? "signIn" })
    if (opts.next !== undefined) query.set("next", opts.next)
    const start = await b.request(`/api/auth/sign-in?${query}`)
    const location = start.headers.get("location") ?? ""
    if (start.status !== 302 || !location.startsWith(LOGTO_ENDPOINT))
      return { start, authorize: null, callbackUrl: null, callback: null }
    const authorize = new URL(location)
    authorize.searchParams.set("login_hint", email)
    if (opts.name) authorize.searchParams.set("mock_name", opts.name)
    if (opts.sub) authorize.searchParams.set("mock_sub", opts.sub)
    if (opts.error) authorize.searchParams.set("mock_error", opts.error)
    const fromIdp = (await idp.handle(new Request(authorize))) as Response
    const back = new URL(fromIdp.headers.get("location") ?? "")
    const callbackUrl = `${back.pathname}${back.search}`
    const callback = await b.request(callbackUrl)
    return { start, authorize, callbackUrl, callback }
  }

  /** Signs up (or in) through the mock Logto; returns the signed-in browser. */
  const signUp = async (
    email: string,
    name = "Test User",
    ip?: string,
    opts: SignInOptions = {},
  ) => {
    const b = browser(ip)
    const { start, callback } = await signInFlow(b, email, { mode: "signUp", name, ...opts })
    const location = callback?.headers.get("location") ?? start.headers.get("location")
    if (callback?.status !== 303 || location?.startsWith("/login"))
      throw new Error(`sign up failed: ${start.status} ${location}`)
    return b
  }

  /** Delivers a Logto webhook event signed with the test signing key. */
  const logtoWebhook = async (event: object, secret = LOGTO_WEBHOOK_SECRET) => {
    const payload = JSON.stringify(event)
    const { hmacSha256Hex } = await import("../src/lib/crypto")
    return app.request(
      `${ORIGIN}/api/logto/webhook`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "logto-signature-sha-256": await hmacSha256Hex(secret, payload),
        },
        body: payload,
      },
      env,
    )
  }

  /** Delivers a Stripe event. A subscription in it becomes what Stripe answers from now on. */
  const webhook = async (event: object, secret = WEBHOOK_SECRET) => {
    const object = (event as { data?: { object?: StripeObject } }).data?.object
    if (object?.object === "subscription")
      stripe.subscriptions.set(String(object.id), { ...object })
    const payload = JSON.stringify(event)
    return app.request(
      `${ORIGIN}/api/stripe/webhook`,
      {
        method: "POST",
        headers: { "stripe-signature": await signStripePayload(payload, secret, clock.now) },
        body: payload,
      },
      env,
    )
  }

  /** Advances the clock in steps and runs a reconcile tick after each. */
  const advance = async (seconds: number, step = 5) => {
    for (let s = 0; s < seconds; s += step) {
      clock.now += step * 1000
      await tick(ctx)
    }
  }

  return {
    app,
    env,
    db,
    d1,
    ctx,
    opts,
    clock,
    outbound,
    stripe,
    browser,
    idp,
    signInFlow,
    signUp,
    webhook,
    logtoWebhook,
    advance,
    get provider() {
      return provider as FakeProvider
    },
  }
}

export const stripeEnv: Partial<Env> = {
  STRIPE_SECRET_KEY: "sk_test_only",
  STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
  STRIPE_PRICE_STANDARD: "price_test_standard",
}

export const mailEnv: Partial<Env> = {
  RESEND_API_KEY: "re_test_only",
  MAIL_FROM: "Agentbox <no-reply@test.example>",
}

/** A signed-in customer with one box and the values for the Stripe fixtures. */
export async function customerWithBox(
  email = "flow@example.com",
  name = "flow-box",
  options: TestOptions = {},
) {
  const t = await setup({ ...options, env: { ...stripeEnv, ...options.env } })
  const b = await t.signUp(email)
  const box = await b.rpc<Box>("boxes/create", { name, location: "fsn1", size: "standard" })
  const customer = await t.db.query.customers.findFirst()
  const end = Math.floor(t.clock.now / 1000) + 7 * 86400
  const vars = {
    customer: "cus_test_1",
    subscription: "sub_test_1",
    box_id: box.id,
    customer_id: customer?.id ?? "",
    status: "trialing",
    trial_end: end,
    period_end: end,
  }
  let events = 0
  /** Delivers `customer.subscription.<kind>` with a new event id. */
  const subscription = async (
    kind: "created" | "updated" | "deleted",
    change: Record<string, string | number> = {},
  ) => {
    events++
    const id = `evt_sub_${events}`
    return t.webhook(
      await fixture(`customer.subscription.${kind}`, { ...vars, ...change, event_id: id }),
    )
  }
  /** The customer paid the open checkout, but no webhook tells us. */
  const payWithoutWebhook = async (id = "sub_test_1") => {
    const [session] = [...t.stripe.sessions.values()].slice(-1)
    Object.assign(session ?? {}, { status: "complete", subscription: id })
    const values = { ...vars, subscription: id, event_id: "never" }
    const { data } = await fixture("customer.subscription.created", values)
    t.stripe.subscriptions.set(id, data.object)
  }
  const getBox = () => b.rpc<Box>("boxes/get", { id: box.id })
  /** Trial started, box built. */
  const makeReady = async () => {
    await subscription("created")
    await t.advance(60)
  }
  return { t, b, box, vars, subscription, payWithoutWebhook, getBox, makeReady }
}

/** Loads a Stripe fixture and fills `"{{placeholders}}"` with JSON values. */
export async function fixture(name: string, vars: Record<string, string | number>) {
  let text = await Bun.file(new URL(`./fixtures/stripe/${name}.json`, import.meta.url)).text()
  for (const [k, v] of Object.entries(vars)) text = text.replaceAll(`"{{${k}}}"`, JSON.stringify(v))
  return JSON.parse(text) as { id: string; type: string; data: { object: Record<string, unknown> } }
}
