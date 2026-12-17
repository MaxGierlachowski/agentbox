import { createTestDb } from "@workspace/cloud-db/testing"
import { createApp } from "../src/app"
import type { WebAuthnVerifier } from "../src/auth/webauthn"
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

/**
 * Stub WebAuthn: a registration response `{ id, challenge }` is valid when `challenge` matches
 * the stored one; an authentication response additionally needs `ok: true`.
 */
export const stubWebAuthn: WebAuthnVerifier = {
  async verifyRegistration(response, expected) {
    const r = response as { id?: string; challenge?: string }
    if (!r.id || r.challenge !== expected.challenge) return null
    return { id: r.id, publicKey: "cHVibGlj", counter: 0, transports: ["internal"] }
  },
  async verifyAuthentication(response, expected, credential) {
    const r = response as { ok?: boolean; challenge?: string }
    if (!r.ok || r.challenge !== expected.challenge) return null
    return { newCounter: credential.counter + 1 }
  },
}

/** The stub credential id of a test user (base64url safe). */
export const credId = (email: string) => `cred-${email.replace(/[^A-Za-z0-9]/g, "_")}`

export interface Outbound {
  url: string
  method: string
  body: string
}

export interface TestOptions {
  env?: Partial<Env>
  /** Answers outbound calls (Stripe, Resend, Turnstile); default 200 `{}`. */
  respond?: (call: Outbound) => Response | undefined
}

export async function setup(options: TestOptions = {}) {
  const { d1, db } = createTestDb()
  const clock = { now: START }
  const now = () => clock.now
  const outbound: Outbound[] = []
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const call = {
      url: String(input instanceof Request ? input.url : input),
      method: init?.method ?? "GET",
      body: init?.body ? String(init.body) : "",
    }
    outbound.push(call)
    return options.respond?.(call) ?? Response.json({})
  }
  let provider: FakeProvider | null = null
  const claimKey = await loadClaimKey(TEST_CLAIM_JWK)
  const opts = {
    now,
    fetch,
    webauthn: stubWebAuthn,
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

  /** Signup with a stubbed passkey; returns the signed-in browser. */
  const signUp = async (email: string, name = "Test User", ip?: string) => {
    const b = browser(ip)
    const opt = await b.request("/api/auth/passkey/register/options", { json: { email, name } })
    if (opt.status !== 200) throw new Error(`register options ${opt.status} ${await opt.text()}`)
    const { flowId, options } = (await opt.json()) as {
      flowId: string
      options: { challenge: string }
    }
    const ver = await b.request("/api/auth/passkey/register/verify", {
      json: { flowId, response: { id: credId(email), challenge: options.challenge } },
    })
    if (ver.status !== 200) throw new Error(`register verify ${ver.status} ${await ver.text()}`)
    return b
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
    signUp,
    webhook,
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
