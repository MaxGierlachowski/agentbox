import type { TeamAction } from "@workspace/cloud-contract"
import { auditLog, boxEvents, createDb, type Db } from "@workspace/cloud-db"
import { type ClaimKey, generateClaimKey, loadClaimKey } from "./claim"
import { type Config, type Env, loadConfig } from "./env"
import type { Fetch } from "./lib/fetch"
import { FakeProvider } from "./provider/fake"
import { HetznerProvider } from "./provider/hetzner"
import type { BoxProvider } from "./provider/types"

/** Seams for tests and local dev. Production uses the defaults. */
export interface AppOptions {
  now?: () => number
  /** Outbound HTTP: Logto, Stripe, Hetzner. */
  fetch?: Fetch
  provider?: (ctx: Ctx) => BoxProvider
  claimKey?: ClaimKey
}

export interface Ctx {
  env: Env
  cfg: Config
  db: Db
  now: () => number
  http: Fetch
  provider: () => BoxProvider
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
  let provider: BoxProvider | null = null
  const ctx: Ctx = {
    env,
    cfg,
    db,
    now,
    http,
    provider: () => {
      if (provider) return provider
      if (opts.provider) provider = opts.provider(ctx)
      else if (cfg.provider === "hetzner") {
        if (!cfg.hcloudToken) throw new Error("HCLOUD_TOKEN is not set")
        provider = new HetznerProvider(
          cfg.hcloudToken,
          http,
          cfg.hcloudApiUrl,
          new URL(cfg.appUrl).hostname,
          cfg.boxImage,
        )
      } else provider = new FakeProvider(db, now)
      return provider
    },
    claimKey: async () => {
      if (opts.claimKey) return opts.claimKey
      if (cfg.claimSigningKey) return loadClaimKey(cfg.claimSigningKey)
      // Real boxes must verify the token against a pinned key: refuse without one.
      if (cfg.provider === "hetzner") return null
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
