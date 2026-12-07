// Test harness: PGlite, the fake provider, a clock that only moves when told, sequential ids, and
// an oRPC client that talks to the api in-process as a signed-in user.
import { createORPCClient } from "@orpc/client"
import { RPCLink } from "@orpc/client/fetch"
import type { ContractRouterClient } from "@orpc/contract"
import { generateKeyPair } from "@workspace/box-cloud"
import type { Contract } from "@workspace/cloud-contract"
import { createDb } from "@workspace/cloud-db"
import { SQL } from "bun"
import { createApi } from "./api/app"
import { createSession, SESSION_COOKIE, userByEmail } from "./api/session"
import { loadConfig } from "./config"
import { type Deps, deriveKeys } from "./deps"
import { createLog } from "./log"
import { FakeProvider } from "./provider/fake"
import type { Clock, Ids } from "./runtime"
import { drain } from "./worker"

export const APP_URL = "https://app.example.test"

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
    ...env,
  })
  const { db, close } = await testDb()
  const clock = new FakeClock()
  const lines: Record<string, unknown>[] = []
  const log = createLog({ role: "test" }, { write: (l) => lines.push(JSON.parse(l)) })
  const fake = new FakeProvider(clock)
  const d: Deps = {
    config,
    db,
    clock,
    ids: seqIds(),
    log,
    provider: fake,
    keys: await deriveKeys(config),
  }
  const api = createApi(d)

  /** A client signed in as `email`. */
  async function client(email = "ada@example.org") {
    const user = await userByEmail(d, email)
    const { token } = await createSession(d, user.id)
    const link = new RPCLink({
      url: `${APP_URL}/api/rpc`,
      headers: { cookie: `${SESSION_COOKIE}=${token}`, origin: APP_URL },
      fetch: async (req) => api.fetch(req),
    })
    const rpc: ContractRouterClient<Contract> = createORPCClient(link)
    return { user, rpc }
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

  return { d, db, clock, fake, api, lines, keys: { claim, edge }, client, until, close }
}
