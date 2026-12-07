// Test harness: PGlite, the fake provider and fake billing, a clock that only moves when told,
// sequential ids, a mailer that keeps mails, and an oRPC client that talks to the api in-process
// as a signed-in user.
import { createORPCClient } from "@orpc/client"
import { RPCLink } from "@orpc/client/fetch"
import type { ContractRouterClient } from "@orpc/contract"
import { generateKeyPair } from "@workspace/box-cloud"
import type { Contract } from "@workspace/cloud-contract"
import { createDb, customers } from "@workspace/cloud-db"
import { SQL } from "bun"
import { eq } from "drizzle-orm"
import Stripe from "stripe"
import { createApi } from "./api/app"
import { createSession, SESSION_COOKIE, userByEmail } from "./api/session"
import { memoryMailer } from "./auth/mail"
import { FakeBilling } from "./billing/fake"
import { syncSubscription } from "./billing/service"
import { customerFor } from "./boxes/service"
import { loadConfig } from "./config"
import { type Deps, deriveKeys, type Fetch } from "./deps"
import { createLog } from "./log"
import { FakeProvider } from "./provider/fake"
import type { Clock, Ids } from "./runtime"
import { drain } from "./worker"

export const APP_URL = "https://app.example.test"
export const WEBHOOK_SECRET = "whsec_test_secret"
export const PRICE = "price_standard_test"

/** Outbound fetch in tests: whatever a test does not route is an error. */
export const noFetch: Fetch = async (req) => {
  throw new Error(`unexpected fetch ${String(req instanceof Request ? req.url : req)}`)
}

export class FakeClock implements Clock {
  constructor(private t = Date.parse("2026-12-07T10:00:00Z")) {}
  now = () => new Date(this.t)
  advance(ms: number) {
    this.t += ms
  }
}

export function seqIds(): Ids {
  let n = 0
  return {
    id: (prefix) => `${prefix}_${++n}`,
    slug: () => `slug${++n}`,
    secret: () => `secret-${++n}-${"x".repeat(16)}`,
  }
}

/**
 * PGlite in memory, or a real Postgres when CLOUD_TEST_DATABASE_URL is set (its tables are dropped
 * first, so point it at a throwaway database).
 */
async function testDb() {
  const url = process.env.CLOUD_TEST_DATABASE_URL
  if (!url) return createDb({})
  const admin = new SQL(url)
  await admin.unsafe(
    "drop schema public cascade; create schema public; drop table if exists __migrations",
  )
  await admin.close()
  return createDb(url)
}

export async function setup(env: Record<string, string> = {}) {
  const claim = await generateKeyPair()
  const edge = await generateKeyPair()
  const config = loadConfig({
    AGENTBOX_ENV: "test",
    APP_URL,
    BOX_DOMAIN: "box.example.test",
    CLAIM_SIGNING_KEY: claim.privateKey,
    EDGE_SIGNING_KEY: edge.privateKey,
    EDGE_ENDPOINT_ID: "edge-endpoint",
    BOX_CALLBACK_SECRET: "callback-secret",
    SESSION_SECRET: "session-secret",
    STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    STRIPE_PRICE_STANDARD: PRICE,
    ...env,
  })
  const { db, close } = await testDb()
  const clock = new FakeClock()
  const lines: Record<string, unknown>[] = []
  const log = createLog({ role: "test" }, { write: (l) => lines.push(JSON.parse(l)) })
  const fake = new FakeProvider(clock)
  const mailer = memoryMailer()
  const billing = new FakeBilling(clock)
  const d: Deps = {
    config,
    db,
    clock,
    ids: seqIds(),
    log,
    provider: fake,
    keys: await deriveKeys(config),
    mailer,
    billing,
    fetch: noFetch,
  }
  const api = createApi(d)
  let closed = false

  /** Goes through Checkout on the fake (no card) and applies the result as the webhook would. */
  async function subscribe(userId: string, status: Stripe.Subscription.Status = "active") {
    const customer = await customerFor(d, userId)
    const stripeCustomerId = await billing.createCustomer({ email: "", customerId: customer.id })
    await db.update(customers).set({ stripeCustomerId }).where(eq(customers.id, customer.id))
    const url = await billing.checkout({
      stripeCustomerId,
      customerId: customer.id,
      price: PRICE,
      trialDays: status === "trialing" ? 7 : null,
      successUrl: APP_URL,
      cancelUrl: APP_URL,
    })
    const { subscription } = billing.completeCheckout(url.split("/").at(-1) ?? "", null)
    billing.setStatus(subscription.id, status)
    await syncSubscription(d, await billing.subscription(subscription.id))
    return subscription.id
  }

  /** POSTs a Stripe event to the webhook, signed like Stripe signs it. */
  async function webhook(event: object, secret = WEBHOOK_SECRET) {
    const payload = JSON.stringify(event)
    return api.request("/api/stripe/webhook", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "stripe-signature": await Stripe.webhooks.generateTestHeaderStringAsync({
          payload,
          secret,
        }),
      },
      body: payload,
    })
  }

  /**
   * A client signed in as `email`, by default with an active subscription (null: none).
   */
  async function client(
    email = "ada@example.org",
    o: { subscription?: Stripe.Subscription.Status | null } = {},
  ) {
    const user = await userByEmail(d, email)
    const status = o.subscription === undefined ? "active" : o.subscription
    if (status) await subscribe(user.id, status)
    const { token } = await createSession(d, user.id)
    return { user, rpc: rpcClient({ cookie: `${SESSION_COOKIE}=${token}` }) }
  }

  /** An oRPC client with these extra headers (a cookie, `x-forwarded-for`), or none. */
  function rpcClient(headers: Record<string, string> = {}): ContractRouterClient<Contract> {
    const link = new RPCLink({
      url: `${APP_URL}/api/rpc`,
      headers: { origin: APP_URL, ...headers },
      fetch: async (req) => api.fetch(req),
    })
    return createORPCClient(link)
  }

  /** Runs the worker and moves the clock in steps until `done` holds (or gives up). */
  async function until(done: () => Promise<boolean> | boolean, stepMs = 5_000, maxSteps = 2_000) {
    for (let i = 0; i < maxSteps; i++) {
      await drain(d, "test-worker")
      if (await done()) return
      clock.advance(stepMs)
    }
    throw new Error("condition not reached")
  }

  return {
    d,
    db,
    clock,
    fake,
    billing,
    mailer,
    api,
    lines,
    keys: { claim, edge },
    client,
    rpcClient,
    subscribe,
    webhook,
    until,
    /** Idempotent, so an afterEach may call it for a test that did not set up. */
    close: async () => {
      if (closed) return
      closed = true
      await close()
    },
  }
}
