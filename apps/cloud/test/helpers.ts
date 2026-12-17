import { createTestDb } from "@workspace/cloud-db/testing"
import { createApp } from "../src/app"
import { createMockIdp, type MockIdp } from "../src/auth/mock-idp"
import { signStripePayload } from "../src/billing/stripe"
import { tick } from "../src/boxes/reconcile"
import { loadClaimKey } from "../src/claim"
import { type Ctx, createCtx } from "../src/ctx"
import type { Env } from "../src/env"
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

export interface TestOptions {
  env?: Partial<Env>
  /** Answers outbound calls (Stripe, Hetzner); default 200 `{}`. Logto calls go to the mock IdP. */
  respond?: (call: Outbound) => Response | undefined
  /** false: no Logto configuration at all. */
  logto?: boolean
}

export async function setup(options: TestOptions = {}) {
  const { d1, db } = createTestDb()
  const clock = { now: START }
  const now = () => clock.now
  const outbound: Outbound[] = []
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
    return options.respond?.(call) ?? Response.json({})
  }
  let provider: FakeProvider | null = null
  const claimKey = await loadClaimKey(TEST_CLAIM_JWK)
  const opts = {
    now,
    fetch,
    claimKey,
    provider: (ctx: Ctx) => {
      provider ??= new FakeProvider(ctx.db, now)
      return provider
    },
  }
  const env: Env = {
    DB: d1 as never,
    APP_URL: ORIGIN,
    BOX_DOMAIN: "box.test.example",
    PROVIDER: "fake",
    ENVIRONMENT: "production",
    ...(options.logto === false ? {} : logtoEnv),
    ...options.env,
  }
  const app = createApp(opts)
  const ctx = createCtx(env, opts)
  ctx.provider()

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

  const webhook = async (event: object, secret = WEBHOOK_SECRET) => {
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
    clock,
    outbound,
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

/** Loads a Stripe fixture and fills `"{{placeholders}}"` with JSON values. */
export async function fixture(name: string, vars: Record<string, string | number>) {
  let text = await Bun.file(new URL(`./fixtures/stripe/${name}.json`, import.meta.url)).text()
  for (const [k, v] of Object.entries(vars)) text = text.replaceAll(`"{{${k}}}"`, JSON.stringify(v))
  return JSON.parse(text) as { id: string; type: string; data: { object: Record<string, unknown> } }
}
