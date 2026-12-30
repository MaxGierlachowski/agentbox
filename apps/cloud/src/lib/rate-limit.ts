import { rateLimits } from "@workspace/cloud-db"
import { eq, sql } from "drizzle-orm"
import type { Ctx } from "../ctx"

/** Limits from cloud-saas.md §6.5 (sign in attempts themselves are limited by Logto). */
export const LIMITS = {
  /** Sign in starts per IP (each creates an OIDC flow row); Logto limits the sign in itself. */
  signIn: { limit: 30, windowMs: 15 * 60_000 },
  /** The apps ask us for the password, and Logto does not limit that: tries per address and per IP. */
  password: { limit: 10, windowMs: 60 * 60_000 },
  passwordIp: { limit: 30, windowMs: 15 * 60_000 },
  /** Requests of the apps to sign in in the browser, per IP. */
  browserSignIn: { limit: 30, windowMs: 15 * 60_000 },
  checkName: { limit: 60, windowMs: 60_000 },
  voucher: { limit: 20, windowMs: 60 * 60_000 },
  createBox: { limit: 20, windowMs: 60 * 60_000 },
  checkout: { limit: 20, windowMs: 60 * 60_000 },
  invite: { limit: 20, windowMs: 60 * 60_000 },
  /** Per box: consents it asks for, and calls for a fresh token (one an hour per service). */
  googleStart: { limit: 30, windowMs: 60 * 60_000 },
  googleRefresh: { limit: 120, windowMs: 60 * 60_000 },
} as const

export type LimitName = keyof typeof LIMITS

/**
 * Fixed window counter in D1, one atomic upsert per hit. Returns the seconds to wait once the limit
 * is exceeded, else 0. Keys never contain raw emails (callers hash them).
 */
export async function waitFor(ctx: Ctx, name: LimitName, subject: string): Promise<number> {
  const { limit, windowMs } = LIMITS[name]
  const now = ctx.now()
  const expired = now - windowMs
  const [row] = await ctx.db
    .insert(rateLimits)
    .values({ key: `${name}:${subject}`, windowStart: now, count: 1 })
    .onConflictDoUpdate({
      target: rateLimits.key,
      set: {
        count: sql`CASE WHEN ${rateLimits.windowStart} <= ${expired} THEN 1 ELSE ${rateLimits.count} + 1 END`,
        windowStart: sql`CASE WHEN ${rateLimits.windowStart} <= ${expired} THEN ${now} ELSE ${rateLimits.windowStart} END`,
      },
    })
    .returning()
  if (!row || row.count <= limit) return 0
  return Math.max(1, Math.ceil((row.windowStart + windowMs - now) / 1000))
}

/** Counts one; false once the limit is exceeded. */
export const hit = async (ctx: Ctx, name: LimitName, subject: string) =>
  (await waitFor(ctx, name, subject)) === 0

export async function resetLimit(ctx: Ctx, name: LimitName, subject: string) {
  await ctx.db.delete(rateLimits).where(eq(rateLimits.key, `${name}:${subject}`))
}

/** Deletes counters whose window is long over (janitor). */
export async function pruneRateLimits(ctx: Ctx) {
  await ctx.db
    .delete(rateLimits)
    .where(sql`${rateLimits.windowStart} < ${ctx.now() - 2 * 60 * 60_000}`)
}
