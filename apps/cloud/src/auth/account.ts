import type { AuthErrorCode } from "@workspace/cloud-contract"
import { backendAccess, customers, sessions, users } from "@workspace/cloud-db"
import { eq } from "drizzle-orm"
import { cancelSubscriptions, deleteStripeCustomer } from "../billing/service"
import { releaseBox } from "../boxes/delete"
import { listBoxes } from "../boxes/service"
import type { Ctx } from "../ctx"
import { newId } from "../lib/crypto"
import { isDisposableEmail, normalizeEmail } from "../lib/disposable"
import { deleteTeamsOf } from "../team/service"
import { deleteTemplatesOf } from "../templates/service"
import type { IdClaims } from "./oidc"
import { type CustomerRow, isInvited, type UserRow } from "./session"

export class SignInRefused extends Error {
  constructor(readonly code: AuthErrorCode) {
    super(code)
  }
}

const emailTaken = async (ctx: Ctx, email: string, exceptUserId: string) => {
  const row = await ctx.db.query.users.findFirst({ where: eq(users.email, email) })
  return row !== undefined && row.id !== exceptUserId
}

/**
 * Finds or creates the local user for a verified Logto ID token: by `sub` first; an unlinked
 * account (made before Logto) with the same, verified email is linked; otherwise a new account.
 * Keeps the email in step with Logto. Throws SignInRefused with the code for `/login?error=`.
 */
export async function upsertLogtoUser(ctx: Ctx, claims: IdClaims): Promise<UserRow> {
  const email = claims.email ? normalizeEmail(claims.email) : null
  if (!isInvited(ctx, email, claims.emailVerified)) throw new SignInRefused("not_invited")
  const name = (claims.name ?? "").slice(0, 80)
  const known = await ctx.db.query.users.findFirst({ where: eq(users.logtoSub, claims.sub) })
  if (known) {
    // A name set here stays; an empty one is filled as soon as Logto knows it.
    if (!known.name && name) await ctx.db.update(users).set({ name }).where(eq(users.id, known.id))
    if (email && email !== known.email && !(await emailTaken(ctx, email, known.id))) {
      await ctx.db
        .update(users)
        .set({ email, emailVerified: claims.emailVerified })
        .where(eq(users.id, known.id))
      await ctx.audit("account.email_changed", known.id, undefined, "logto")
    } else if (email === known.email && claims.emailVerified !== known.emailVerified) {
      await ctx.db
        .update(users)
        .set({ emailVerified: claims.emailVerified })
        .where(eq(users.id, known.id))
    }
    return (await ctx.db.query.users.findFirst({ where: eq(users.id, known.id) })) as UserRow
  }

  if (!email) throw new SignInRefused("email")
  const byEmail = await ctx.db.query.users.findFirst({ where: eq(users.email, email) })
  if (byEmail) {
    // Link only an unlinked account, and only on a proven address (account pre-hijacking).
    if (byEmail.logtoSub !== null || byEmail.deletedAt || !claims.emailVerified)
      throw new SignInRefused("conflict")
    await ctx.db.batch([
      ctx.db
        .update(users)
        .set({ logtoSub: claims.sub, emailVerified: true, name: byEmail.name || name })
        .where(eq(users.id, byEmail.id)),
      // Sessions an unverified account had were not proven to be the owner's.
      ...(byEmail.emailVerified
        ? []
        : [ctx.db.delete(sessions).where(eq(sessions.userId, byEmail.id))]),
    ])
    await ctx.audit("account.linked", byEmail.id, undefined, "logto")
    return (await ctx.db.query.users.findFirst({ where: eq(users.id, byEmail.id) })) as UserRow
  }

  if (isDisposableEmail(email)) throw new SignInRefused("disposable")
  const now = ctx.now()
  const id = newId("usr")
  await ctx.db.batch([
    ctx.db.insert(users).values({
      id,
      email,
      name,
      emailVerified: claims.emailVerified,
      logtoSub: claims.sub,
      createdAt: now,
    }),
    ctx.db.insert(customers).values({ id: newId("cus"), userId: id, createdAt: now }),
  ])
  await ctx.audit("account.created", id, undefined, "logto")
  return (await ctx.db.query.users.findFirst({ where: eq(users.id, id) })) as UserRow
}

export async function customerOf(ctx: Ctx, userId: string): Promise<CustomerRow> {
  const row = await ctx.db.query.customers.findFirst({ where: eq(customers.userId, userId) })
  if (!row) throw new Error("customer row missing")
  return row
}

/** Ends all billing and marks every box for destruction. Safe to repeat. */
export async function releaseAccount(ctx: Ctx, customer: CustomerRow) {
  const live = (await listBoxes(ctx, customer.id)).filter((b) => b.desiredState !== "deleted")
  for (const box of live) await releaseBox(ctx, box)
  await cancelSubscriptions(ctx, { customerId: customer.id })
}

/**
 * Local half of deleting an account: cancels subscriptions, marks boxes for destruction, ends
 * sessions and removes personal data. The Logto user is deleted by the caller (or already gone,
 * when this runs from the User.Deleted webhook).
 */
export async function deleteLocalAccount(ctx: Ctx, user: UserRow, reason: string) {
  const customer = await customerOf(ctx, user.id)
  await releaseAccount(ctx, customer)
  await deleteStripeCustomer(ctx, customer)
  await deleteTeamsOf(ctx, user, customer.id)
  await deleteTemplatesOf(ctx, customer.id)
  await ctx.db.delete(sessions).where(eq(sessions.userId, user.id))
  await ctx.db.delete(backendAccess).where(eq(backendAccess.userId, user.id))
  await ctx.db
    .update(users)
    .set({
      email: `deleted-${user.id}@invalid`,
      name: "",
      logtoSub: null,
      deletedAt: ctx.now(),
    })
    .where(eq(users.id, user.id))
  await ctx.audit("account.deleted", user.id, undefined, reason)
}

// ---- Logto webhook ---------------------------------------------------------------------------

export interface LogtoWebhookEvent {
  event?: unknown
  createdAt?: unknown
  userId?: unknown
  params?: { userId?: unknown } | null
  data?: { id?: unknown; primaryEmail?: unknown; name?: unknown } | null
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null)

/** Applies User.Deleted and User.Data.Updated; other events are ignored. Returns what it did. */
export async function applyLogtoEvent(
  ctx: Ctx,
  body: LogtoWebhookEvent,
): Promise<"deleted" | "updated" | "ignored"> {
  const event = str(body.event)
  if (event !== "User.Deleted" && event !== "User.Data.Updated") return "ignored"
  const sub = str(body.params?.userId) ?? str(body.data?.id) ?? str(body.userId)
  if (!sub) return "ignored"
  const user = await ctx.db.query.users.findFirst({ where: eq(users.logtoSub, sub) })
  if (!user || user.deletedAt) return "ignored"

  if (event === "User.Deleted") {
    await deleteLocalAccount(ctx, user, "logto webhook")
    return "deleted"
  }

  // Deliveries can arrive late or twice: apply only events newer than the last one applied.
  const at = Date.parse(str(body.createdAt) ?? "")
  if (Number.isFinite(at) && user.logtoSyncedAt !== null && at <= user.logtoSyncedAt)
    return "ignored"
  const set: Partial<typeof users.$inferInsert> = {}
  if (Number.isFinite(at)) set.logtoSyncedAt = at
  const email = str(body.data?.primaryEmail)
  if (email) {
    const normalized = normalizeEmail(email)
    if (normalized !== user.email) {
      if (await emailTaken(ctx, normalized, user.id))
        console.warn("logto webhook: new email belongs to another account, kept the old one")
      else {
        // Logto verifies an address before it becomes the primary email.
        set.email = normalized
        set.emailVerified = true
      }
    }
  }
  const name = str(body.data?.name)
  if (name && name !== user.name) set.name = name.slice(0, 80)
  if (Object.keys(set).length) await ctx.db.update(users).set(set).where(eq(users.id, user.id))
  if (set.email) await ctx.audit("account.email_changed", user.id, undefined, "logto webhook")
  return "updated"
}
