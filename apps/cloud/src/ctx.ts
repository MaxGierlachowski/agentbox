import type { BackendId, TeamAction } from "@workspace/cloud-contract"
import { auditLog, boxEvents, createDb, type Db } from "@workspace/cloud-db"
import { type ClaimKey, generateClaimKey, loadClaimKey } from "./claim"
import { type Config, type Env, loadConfig } from "./env"
import type { Fetch } from "./lib/fetch"
import { type Backends, openBackends } from "./provider/backends"
import type { BoxProvider } from "./provider/types"

/** Seams for tests and local dev. Production uses the defaults. */
export interface AppOptions {
  now?: () => number
  /** Outbound HTTP: Logto, Stripe, the backends. */
  fetch?: Fetch
  backends?: (ctx: Ctx) => Backends
  claimKey?: ClaimKey
  sleep?: (ms: number) => Promise<unknown>
}

export interface Ctx {
  env: Env
  cfg: Config
  db: Db
  now: () => number
  http: Fetch
  sleep: (ms: number) => Promise<unknown>
  /** The backends that are set up, the default first. */
  backends: () => Backends
  backendOf: (box: { backend: string | null }) => BackendId
  /** The backend a box lives on. Throws when it is not set up (any more). */
  providerOf: (box: { backend: string | null }) => BoxProvider
  claimKey: () => Promise<ClaimKey | null>
  audit: (action: string, userId: string | null, target?: string, detail?: string) => Promise<void>
  /** An audit entry the admins of the team see too; `target` is a box or a person. */
  teamAudit: (
    teamId: string,
    action: TeamAction,
    userId: string,
    target?: string,
    detail?: string,
  ) => Promise<void>
  boxEvent: (boxId: string, kind: string, message: string) => Promise<void>
}

/** One function per isolate, so caches keyed by it (OIDC discovery, JWKS) live across requests. */
const globalFetch: Fetch = (input, init) => fetch(input, init)

let ephemeralKey: Promise<ClaimKey> | null = null

export function createCtx(env: Env, opts: AppOptions = {}): Ctx {
  const cfg = loadConfig(env)
  const db = createDb(env.DB as never)
  const now = opts.now ?? Date.now
  const http = opts.fetch ?? globalFetch
  let backends: Backends | null = null
  const ctx: Ctx = {
    env,
    cfg,
    db,
    now,
    http,
    sleep: opts.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    backends: () => {
      backends ??= (opts.backends ?? openBackends)(ctx)
      return backends
    },
    backendOf: (box) => (box.backend as BackendId | null) ?? cfg.backends[0],
    providerOf: (box) => {
      const id = ctx.backendOf(box)
      const provider = ctx.backends().get(id)
      if (!provider) throw new Error(`backend ${id} is not set up`)
      return provider
    },
    claimKey: async () => {
      if (opts.claimKey) return opts.claimKey
      if (cfg.claimSigningKey) return loadClaimKey(cfg.claimSigningKey)
      // Real boxes must verify the token against a pinned key: refuse without one.
      if (cfg.backends.some((id) => id !== "fake")) return null
      ephemeralKey ??= generateClaimKey()
      return ephemeralKey
    },
    audit: async (action, userId, target, detail) => {
      await db.insert(auditLog).values({ at: now(), userId, action, target, detail })
    },
    teamAudit: async (teamId, action, userId, target, detail) => {
      await db.insert(auditLog).values({ at: now(), teamId, userId, action, target, detail })
    },
    boxEvent: async (boxId, kind, message) => {
      await db.insert(boxEvents).values({ boxId, at: now(), kind, message })
    },
  }
  return ctx
}
