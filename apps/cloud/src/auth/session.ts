import type { TeamRole } from "@workspace/cloud-contract"
import { boxes, customers, sessions, teamMembers, users } from "@workspace/cloud-db"
import { and, eq, gt, isNull } from "drizzle-orm"
import type { Context } from "hono"
import { deleteCookie, getCookie, setCookie } from "hono/cookie"
import type { Ctx } from "../ctx"
import { newId, randomToken, sha256Hex } from "../lib/crypto"

export const SESSION_TTL_MS = 30 * 24 * 60 * 60_000
/** Sliding expiry is refreshed at most once per hour to keep D1 writes low. */
const REFRESH_AFTER_MS = 60 * 60_000

export type UserRow = typeof users.$inferSelect
export type CustomerRow = typeof customers.$inferSelect

export interface SessionInfo {
  id: string
  user: UserRow
  /** The team this browser works in: the user's own, or one they are a member of. */
  customer: CustomerRow
  role: TeamRole
  /** The expiry just moved: send the cookie again, or the browser drops it after 30 days. */
  refreshed: boolean
}

/** Everybody, unless a list says who may use this environment (staging). */
export function isInvited(ctx: Ctx, email: string | null, emailVerified: boolean) {
  const allowed = ctx.cfg.allowedEmails
  return !allowed || (email !== null && emailVerified && allowed.includes(email))
}

export async function createSession(ctx: Ctx, userId: string, userAgent: string) {
  const token = randomToken()
  const now = ctx.now()
  await ctx.db.insert(sessions).values({
    id: newId("ses"),
    tokenHash: await sha256Hex(token),
    userId,
    teamId: await firstTeam(ctx, userId),
    userAgent: userAgent.slice(0, 300),
    createdAt: now,
    lastSeenAt: now,
    expiresAt: now + SESSION_TTL_MS,
  })
  return token
}

/**
 * Where a new browser starts: null for the user's own team. Who has no box but was invited to a team starts
 * there, not at the order of a box.
 */
async function firstTeam(ctx: Ctx, userId: string) {
  const [box] = await ctx.db
    .select({ id: boxes.id })
    .from(boxes)
    .innerJoin(customers, eq(customers.id, boxes.customerId))
    .where(and(eq(customers.userId, userId), isNull(boxes.deletedAt)))
    .limit(1)
  if (box) return null
  const [team] = await ctx.db
    .select({ id: teamMembers.customerId })
    .from(teamMembers)
    .where(eq(teamMembers.userId, userId))
    .orderBy(teamMembers.createdAt)
    .limit(1)
  return team?.id ?? null
}

/** Resolves a session token; refreshes the sliding expiry. Null for unknown or expired tokens. */
export async function readSession(
  ctx: Ctx,
  token: string | undefined,
): Promise<SessionInfo | null> {
  if (!token || token.length > 100) return null
  const now = ctx.now()
  const [row] = await ctx.db
    .select({ session: sessions, user: users, customer: customers })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .innerJoin(customers, eq(customers.userId, users.id))
    .where(and(eq(sessions.tokenHash, await sha256Hex(token)), gt(sessions.expiresAt, now)))
    .limit(1)
  if (!row || row.user.deletedAt) return null
  if (!isInvited(ctx, row.user.email, row.user.emailVerified)) return null
  const refreshed = now - row.session.lastSeenAt > REFRESH_AFTER_MS
  if (refreshed) {
    await ctx.db
      .update(sessions)
      .set({ lastSeenAt: now, expiresAt: now + SESSION_TTL_MS })
      .where(eq(sessions.id, row.session.id))
  }
  const { id, teamId } = row.session
  const team = teamId ? await memberTeam(ctx, row.user.id, teamId) : undefined
  return { id, user: row.user, customer: row.customer, role: "owner", ...team, refreshed }
}

/** Somebody else's team, only as long as the user is in it. */
async function memberTeam(ctx: Ctx, userId: string, customerId: string) {
  const [row] = await ctx.db
    .select({ customer: customers, role: teamMembers.role })
    .from(teamMembers)
    .innerJoin(customers, eq(customers.id, teamMembers.customerId))
    .where(and(eq(teamMembers.userId, userId), eq(teamMembers.customerId, customerId)))
    .limit(1)
  return row
}

export function setSessionCookie(c: Context, ctx: Ctx, token: string) {
  setCookie(c, ctx.cfg.sessionCookie, token, {
    httpOnly: true,
    secure: ctx.cfg.secureCookies,
    sameSite: "Lax",
    path: "/",
    maxAge: SESSION_TTL_MS / 1000,
  })
}

export const sessionToken = (c: Context, ctx: Ctx) => getCookie(c, ctx.cfg.sessionCookie)

export function clearSessionCookie(c: Context, ctx: Ctx) {
  deleteCookie(c, ctx.cfg.sessionCookie, { path: "/", secure: ctx.cfg.secureCookies })
}

export async function destroySession(ctx: Ctx, token: string | undefined) {
  if (!token) return
  await ctx.db.delete(sessions).where(eq(sessions.tokenHash, await sha256Hex(token)))
}
