// Sessions: an opaque cookie whose SHA-256 is the row id. The sign-in flows that create sessions
// (magic link, GitHub) are package C2; `bun run dev` signs in through /api/dev/login.
import { createHash } from "node:crypto"
import { sessions, users } from "@workspace/cloud-db"
import { and, eq, gt } from "drizzle-orm"
import type { Deps } from "../deps"

export const SESSION_COOKIE = "agentbox_session"
export const SESSION_DAYS = 30

export type User = typeof users.$inferSelect

const hash = (token: string) => createHash("sha256").update(token).digest("hex")

export async function createSession(d: Deps, userId: string) {
  const token = d.ids.secret()
  const now = d.clock.now()
  await d.db.insert(sessions).values({
    id: hash(token),
    userId,
    expiresAt: new Date(now.getTime() + SESSION_DAYS * 86_400_000),
    createdAt: now,
  })
  return { token, maxAge: SESSION_DAYS * 86_400 }
}

export async function userForSession(d: Deps, token: string | undefined): Promise<User | null> {
  if (!token) return null
  const [row] = await d.db
    .select({ user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, hash(token)), gt(sessions.expiresAt, d.clock.now())))
  return row?.user ?? null
}

export async function revokeSession(d: Deps, token: string) {
  await d.db.delete(sessions).where(eq(sessions.id, hash(token)))
}

export async function userByEmail(d: Deps, email: string) {
  const normalized = email.trim().toLowerCase()
  await d.db
    .insert(users)
    .values({ id: d.ids.id("usr"), email: normalized, createdAt: d.clock.now() })
    .onConflictDoNothing({ target: users.email })
  const [user] = await d.db.select().from(users).where(eq(users.email, normalized))
  if (!user) throw new Error("user missing")
  return user
}
