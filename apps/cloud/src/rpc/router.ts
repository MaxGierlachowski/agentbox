import { implement, ORPCError } from "@orpc/server"
import { cloudContract } from "@workspace/cloud-contract"
import {
  boxes,
  loginTokens,
  passkeys,
  sessions,
  users,
  webauthnChallenges,
} from "@workspace/cloud-db"
import { and, desc, eq, isNull, ne } from "drizzle-orm"
import type { SessionInfo } from "../auth/session"
import { cancelSubscriptions, createCheckout, createPortal, getBilling } from "../billing/service"
import { StripeError } from "../billing/stripe"
import {
  boxProgress,
  checkName,
  createBox,
  deleteBox,
  listBoxes,
  nextStep,
  openUrl,
  ownedBox,
  retryBox,
  setDesired,
  toApiBox,
  UserError,
} from "../boxes/service"
import type { Ctx } from "../ctx"
import { hit } from "../lib/rate-limit"

export interface RpcContext {
  ctx: Ctx
  session: SessionInfo | null
  ip: string
}

const os = implement(cloudContract).$context<RpcContext>()

/** Every procedure needs a session; handlers get the user and customer from it. */
const authed = os.middleware(({ context, next }) => {
  if (!context.session) throw new ORPCError("UNAUTHORIZED", { message: "Sign in to continue." })
  return next({ context: { session: context.session } })
})

/** User errors keep their message; anything else becomes a generic 500 without internals. */
async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof ORPCError) throw err
    if (err instanceof UserError) throw new ORPCError(err.code, { message: err.message })
    if (err instanceof StripeError)
      throw new ORPCError("BAD_GATEWAY", {
        message: "Billing is unavailable right now. Try again.",
      })
    console.error("rpc error", err instanceof Error ? err.message.slice(0, 200) : "unknown")
    throw new ORPCError("INTERNAL_SERVER_ERROR", { message: "Something went wrong. Try again." })
  }
}

const iso = (ms: number) => new Date(ms).toISOString()

export const router = (() => {
  const a = os.use(authed)
  return os.router({
    me: a.me.handler(({ context: { ctx, session } }) =>
      guard(async () => {
        const { next, boxId } = await nextStep(ctx, session.customer.id)
        const u = session.user
        return {
          user: {
            id: u.id,
            email: u.email,
            name: u.name,
            emailVerified: u.emailVerified,
            createdAt: iso(u.createdAt),
          },
          billing: await getBilling(ctx, session.customer.id),
          next,
          boxId,
        }
      }),
    ),

    account: {
      update: a.account.update.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          await ctx.db
            .update(users)
            .set({ name: input.name.trim() })
            .where(eq(users.id, session.user.id))
          return { ok: true }
        }),
      ),
      passkeys: a.account.passkeys.handler(({ context: { ctx, session } }) =>
        guard(async () => {
          const rows = await ctx.db
            .select()
            .from(passkeys)
            .where(eq(passkeys.userId, session.user.id))
            .orderBy(desc(passkeys.createdAt))
          return rows.map((p) => ({
            id: p.id,
            label: p.label,
            createdAt: iso(p.createdAt),
            lastUsedAt: p.lastUsedAt === null ? null : iso(p.lastUsedAt),
          }))
        }),
      ),
      removePasskey: a.account.removePasskey.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          const mine = await ctx.db
            .select({ id: passkeys.id })
            .from(passkeys)
            .where(eq(passkeys.userId, session.user.id))
          if (!mine.some((p) => p.id === input.id))
            throw new UserError("NOT_FOUND", "Passkey not found")
          if (mine.length === 1 && !(ctx.cfg.mail && session.user.emailVerified))
            throw new UserError(
              "CONFLICT",
              "This is your only way to sign in. Add another passkey first.",
            )
          await ctx.db
            .delete(passkeys)
            .where(and(eq(passkeys.id, input.id), eq(passkeys.userId, session.user.id)))
          await ctx.audit("passkey.removed", session.user.id)
          return { ok: true }
        }),
      ),
      sessions: a.account.sessions.handler(({ context: { ctx, session } }) =>
        guard(async () => {
          const rows = await ctx.db
            .select()
            .from(sessions)
            .where(eq(sessions.userId, session.user.id))
            .orderBy(desc(sessions.lastSeenAt))
          return rows.map((s) => ({
            id: s.id,
            current: s.id === session.id,
            userAgent: s.userAgent,
            createdAt: iso(s.createdAt),
            lastSeenAt: iso(s.lastSeenAt),
          }))
        }),
      ),
      revokeSession: a.account.revokeSession.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          const res = await ctx.db
            .delete(sessions)
            .where(and(eq(sessions.id, input.id), eq(sessions.userId, session.user.id)))
            .run()
          if (res.meta.changes === 0) throw new UserError("NOT_FOUND", "Session not found")
          return { ok: true }
        }),
      ),
      revokeOtherSessions: a.account.revokeOtherSessions.handler(({ context: { ctx, session } }) =>
        guard(async () => {
          await ctx.db
            .delete(sessions)
            .where(and(eq(sessions.userId, session.user.id), ne(sessions.id, session.id)))
          return { ok: true }
        }),
      ),
      delete: a.account.delete.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          const user = session.user
          if (input.confirmEmail.trim().toLowerCase() !== user.email)
            throw new UserError("BAD_REQUEST", "Type your email address to confirm.")
          await cancelSubscriptions(ctx, session.customer.id)
          const now = ctx.now()
          await ctx.db
            .update(boxes)
            .set({ desiredState: "deleted", updatedAt: now })
            .where(and(eq(boxes.customerId, session.customer.id), isNull(boxes.deletedAt)))
          await ctx.db.delete(loginTokens).where(eq(loginTokens.email, user.email))
          await ctx.db.delete(webauthnChallenges).where(eq(webauthnChallenges.userId, user.id))
          await ctx.db.delete(passkeys).where(eq(passkeys.userId, user.id))
          await ctx.db.delete(sessions).where(eq(sessions.userId, user.id))
          await ctx.db
            .update(users)
            .set({ email: `deleted-${user.id}@invalid`, name: "", deletedAt: now })
            .where(eq(users.id, user.id))
          await ctx.audit("account.deleted", user.id)
          return { ok: true }
        }),
      ),
    },

    boxes: {
      list: a.boxes.list.handler(({ context: { ctx, session } }) =>
        guard(async () =>
          (await listBoxes(ctx, session.customer.id))
            .filter((b) => b.desiredState !== "deleted")
            .map((b) => toApiBox(ctx, b)),
        ),
      ),
      get: a.boxes.get.handler(({ input, context: { ctx, session } }) =>
        guard(async () => toApiBox(ctx, await ownedBox(ctx, session.customer.id, input.id))),
      ),
      progress: a.boxes.progress.handler(({ input, context: { ctx, session } }) =>
        guard(async () => boxProgress(ctx, await ownedBox(ctx, session.customer.id, input.id))),
      ),
      checkName: a.boxes.checkName.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          if (!(await hit(ctx, "checkName", session.user.id)))
            throw new ORPCError("TOO_MANY_REQUESTS", { message: "Slow down a little." })
          return checkName(ctx, input.name.trim().toLowerCase())
        }),
      ),
      create: a.boxes.create.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          const box = await createBox(ctx, session.customer, input)
          await ctx.audit("box.created", session.user.id, box.id)
          return toApiBox(ctx, box)
        }),
      ),
      start: a.boxes.start.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          const box = await ownedBox(ctx, session.customer.id, input.id)
          return toApiBox(ctx, await setDesired(ctx, box, "running"))
        }),
      ),
      stop: a.boxes.stop.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          const box = await ownedBox(ctx, session.customer.id, input.id)
          return toApiBox(ctx, await setDesired(ctx, box, "stopped"))
        }),
      ),
      retry: a.boxes.retry.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          const box = await ownedBox(ctx, session.customer.id, input.id)
          return toApiBox(ctx, await retryBox(ctx, box))
        }),
      ),
      delete: a.boxes.delete.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          const box = await ownedBox(ctx, session.customer.id, input.id)
          await deleteBox(ctx, box, input.confirmName)
          await ctx.audit("box.deleted", session.user.id, box.id)
          return { ok: true }
        }),
      ),
      openUrl: a.boxes.openUrl.handler(({ input, context: { ctx, session } }) =>
        guard(async () => openUrl(ctx, await ownedBox(ctx, session.customer.id, input.id))),
      ),
    },

    billing: {
      get: a.billing.get.handler(({ context: { ctx, session } }) =>
        guard(() => getBilling(ctx, session.customer.id)),
      ),
      checkout: a.billing.checkout.handler(({ input, context: { ctx, session } }) =>
        guard(() => createCheckout(ctx, session.user, session.customer, input.boxId)),
      ),
      portal: a.billing.portal.handler(({ context: { ctx, session } }) =>
        guard(() => createPortal(ctx, session.customer)),
      ),
    },
  })
})()
