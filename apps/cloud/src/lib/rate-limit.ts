import { rateLimits } from "@workspace/cloud-db"
import { sql } from "drizzle-orm"
import type { Ctx } from "../ctx"

/** Limits from cloud-saas.md §6.5 (sign in attempts themselves are limited by Logto). */
export const LIMITS = {
  /** Sign in starts per IP (each creates an OIDC flow row); Logto limits the sign in itself. */
  signIn: { limit: 30, windowMs: 15 * 60_000 },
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
 * Fixed window counter in D1, one atomic upsert per hit. Returns false once the limit is
 * exceeded. Keys never contain raw emails (callers hash them).
 */
export async function hit(ctx: Ctx, name: LimitName, subject: string): Promise<boolean> {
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
    .returning({ count: rateLimits.count })
  return (row?.count ?? 1) <= limit
}

/** Deletes counters whose window is long over (janitor). */
export async function pruneRateLimits(ctx: Ctx) {
  await ctx.db
    .delete(rateLimits)
    .where(sql`${rateLimits.windowStart} < ${ctx.now() - 2 * 60 * 60_000}`)
}
