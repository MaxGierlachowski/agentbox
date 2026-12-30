import { implement, ORPCError } from "@orpc/server"
import { cloudContract, type Me } from "@workspace/cloud-contract"
import { customers, sessions, users } from "@workspace/cloud-db"
import { and, desc, eq, ne } from "drizzle-orm"
import { customerOf, deleteLocalAccount, releaseAccount } from "../auth/account"
import { deleteLogtoUser, OidcError, updateLogtoName } from "../auth/oidc"
import type { SessionInfo } from "../auth/session"
import {
  closeOpenOrder,
  createCheckout,
  createPortal,
  getBilling,
  getHistory,
  keepSubscription,
} from "../billing/service"
import { StripeError } from "../billing/stripe"
import { findVoucher } from "../billing/voucher"
import { deleteBox } from "../boxes/delete"
import { restartBox } from "../boxes/reconcile"
import {
  allowedBackends,
  boxProgress,
  checkName,
  createBox,
  listBackups,
  listBoxes,
  mayUse,
  nextStep,
  openUrl,
  restoreBox,
  retryBox,
  sessionBox,
  setDesired,
  toApiBox,
  UserError,
  unpaidBox,
} from "../boxes/service"
import type { Ctx } from "../ctx"
import { hit, type LimitName } from "../lib/rate-limit"
import { confirmConnect, connectRequest } from "../signin/browser"
import {
  acceptInvite,
  activity,
  declineInvite,
  invite,
  myTeams,
  people,
  removeMember,
  revokeInvite,
  setBoxAccess,
  setRole,
  switchTeam,
} from "../team/service"
import { deleteTemplate, findTemplate, listTemplates, saveTemplate } from "../templates/service"

export interface RpcContext {
  ctx: Ctx
  session: SessionInfo | null
  ip: string
  /** The team the page was showing (`TEAM_HEADER`). */
  team?: string
}

const os = implement(cloudContract).$context<RpcContext>()

/** Every procedure needs a session; handlers get the user and customer from it. */
const authed = os.middleware(({ context, next }) => {
  if (!context.session) throw new ORPCError("UNAUTHORIZED", { message: "Sign in to continue." })
  return next({ context: { session: context.session } })
})

/** Switched in another tab: never change anything for a team the page does not show. */
const shownTeam = authed.concat(({ context, next }) => {
  if (context.team && context.team !== context.session.customer.id)
    throw new ORPCError("CONFLICT", {
      message: "You switched to another team in this browser. Reload this page first.",
    })
  return next()
})

/** Ordering, billing and people: not for plain members of a team. */
const adminOnly = shownTeam.concat(({ context, next }) => {
  if (context.session.role === "member")
    throw new ORPCError("FORBIDDEN", { message: "Ask an admin of the team to do this." })
  return next()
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
    if (err instanceof OidcError) {
      console.error("logto error", err.message.slice(0, 200))
      throw new ORPCError("BAD_GATEWAY", {
        message: "The sign in service is unavailable right now. Try again.",
      })
    }
    console.error("rpc error", err instanceof Error ? err.message.slice(0, 200) : "unknown")
    throw new ORPCError("INTERNAL_SERVER_ERROR", { message: "Something went wrong. Try again." })
  }
}

async function limit(ctx: Ctx, name: LimitName, session: SessionInfo) {
  if (!(await hit(ctx, name, session.user.id)))
    throw new ORPCError("TOO_MANY_REQUESTS", { message: "Slow down a little." })
}

/** Invited people and members have nothing to order: they start at the team or its boxes. */
function firstStep(
  step: Pick<Me, "next" | "boxId">,
  { team, invites }: Pick<Me, "team" | "invites">,
): Pick<Me, "next" | "boxId"> {
  if (step.next === "new-box" && invites.length > 0) return { next: "team", boxId: null }
  if (step.next !== "boxes" && team.role === "member") return { next: "boxes", boxId: null }
  return step
}

const iso = (ms: number) => new Date(ms).toISOString()

export const router = (() => {
  const a = os.use(authed)
  const admin = os.use(adminOnly)
  return os.router({
    me: a.me.handler(({ context: { ctx, session } }) =>
      guard(async () => {
        const step = await nextStep(ctx, session.customer.id)
        const teams = await myTeams(ctx, session)
        const u = session.user
        return {
          user: {
            id: u.id,
            email: u.email,
            name: u.name,
            emailVerified: u.emailVerified,
            createdAt: iso(u.createdAt),
          },
          ...teams,
          billing: await getBilling(ctx, session.customer),
          ...firstStep(step, teams),
        }
      }),
    ),

    account: {
      update: a.account.update.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          const name = input.name.trim()
          if (!name) throw new UserError("BAD_REQUEST", "Enter a name.")
          await ctx.db.update(users).set({ name }).where(eq(users.id, session.user.id))
          // Best effort: the Logto profile shows the same name (needs the M2M app).
          const { logto } = ctx.cfg
          if (logto?.management && session.user.logtoSub)
            await updateLogtoName(ctx, logto, session.user.logtoSub, name).catch(() =>
              console.warn("logto name sync failed"),
            )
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
          const { logto } = ctx.cfg
          if (user.logtoSub && !logto?.management)
            throw new UserError(
              "PRECONDITION_FAILED",
              "Account deletion is not available yet. Write to support and we delete it for you.",
            )
          // Stripe first: a failure there must not leave a paid subscription without an account.
          await releaseAccount(ctx, await customerOf(ctx, user.id))
          if (user.logtoSub && logto) await deleteLogtoUser(ctx, logto, user.logtoSub)
          await deleteLocalAccount(ctx, user, "user")
          return { ok: true }
        }),
      ),
    },

    connect: {
      get: a.connect.get.handler(({ input, context: { ctx } }) =>
        guard(() => connectRequest(ctx, input.id)),
      ),
      confirm: a.connect.confirm.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          await confirmConnect(ctx, session.user.id, input)
          return { ok: true }
        }),
      ),
    },

    team: {
      people: a.team.people.handler(({ context: { ctx, session } }) =>
        guard(() => people(ctx, session)),
      ),
      rename: admin.team.rename.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          await ctx.db
            .update(customers)
            .set({ teamName: input.name })
            .where(eq(customers.id, session.customer.id))
          return { ok: true }
        }),
      ),
      invite: admin.team.invite.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          await limit(ctx, "invite", session)
          return invite(ctx, session, input)
        }),
      ),
      revokeInvite: admin.team.revokeInvite.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          await revokeInvite(ctx, session.customer.id, input.id)
          return { ok: true }
        }),
      ),
      setRole: admin.team.setRole.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          await setRole(ctx, session, input)
          return { ok: true }
        }),
      ),
      remove: a.team.remove.use(shownTeam).handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          await removeMember(ctx, session, input.userId)
          return { ok: true }
        }),
      ),
      activity: admin.team.activity.handler(({ context: { ctx, session } }) =>
        guard(() => activity(ctx, session.customer.id)),
      ),
      switch: a.team.switch.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          await switchTeam(ctx, session, input.id)
          return { ok: true }
        }),
      ),
      accept: a.team.accept.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          await acceptInvite(ctx, session, input.id)
          return { ok: true }
        }),
      ),
      decline: a.team.decline.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          await declineInvite(ctx, session.user, input.id)
          return { ok: true }
        }),
      ),
    },

    templates: {
      list: a.templates.list.handler(({ context: { ctx, session } }) =>
        guard(() => listTemplates(ctx, session.customer.id)),
      ),
      save: admin.templates.save.handler(({ input, context: { ctx, session } }) =>
        guard(() => saveTemplate(ctx, session.customer.id, input)),
      ),
      delete: admin.templates.delete.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          await deleteTemplate(ctx, session.customer.id, input.id)
          return { ok: true }
        }),
      ),
    },

    boxes: {
      list: a.boxes.list.handler(({ context: { ctx, session } }) =>
        guard(async () =>
          Promise.all(
            (await listBoxes(ctx, session.customer.id))
              .filter(
                (b) => b.desiredState !== "deleted" && mayUse(b, session.role, session.user.id),
              )
              .map((b) => toApiBox(ctx, b)),
          ),
        ),
      ),
      backends: a.boxes.backends.handler(({ context: { ctx, session } }) =>
        guard(() => allowedBackends(ctx, session.user.id)),
      ),
      get: a.boxes.get.handler(({ input, context: { ctx, session } }) =>
        guard(async () => toApiBox(ctx, await sessionBox(ctx, session, input.id))),
      ),
      progress: a.boxes.progress.handler(({ input, context: { ctx, session } }) =>
        guard(async () => boxProgress(ctx, await sessionBox(ctx, session, input.id))),
      ),
      checkName: a.boxes.checkName.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          await limit(ctx, "checkName", session)
          const own = await unpaidBox(ctx, session.customer.id)
          return checkName(ctx, session.customer.id, input.name.trim().toLowerCase(), own?.id)
        }),
      ),
      create: admin.boxes.create.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          await limit(ctx, "createBox", session)
          await closeOpenOrder(ctx, session.customer)
          const { templateId, ...order } = input
          const template = templateId
            ? await findTemplate(ctx, session.customer.id, templateId)
            : null
          const box = await createBox(ctx, session.customer, session.user.id, {
            ...order,
            template,
          })
          await ctx.teamAudit(session.customer.id, "box.created", session.user.id, box.id)
          return toApiBox(ctx, box)
        }),
      ),
      start: a.boxes.start.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          const box = await sessionBox(ctx, session, input.id)
          const next = await setDesired(ctx, box, "running")
          await ctx.teamAudit(session.customer.id, "box.started", session.user.id, box.id)
          return toApiBox(ctx, next)
        }),
      ),
      stop: a.boxes.stop.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          const box = await sessionBox(ctx, session, input.id)
          const next = await setDesired(ctx, box, "stopped")
          await ctx.teamAudit(session.customer.id, "box.stopped", session.user.id, box.id)
          return toApiBox(ctx, next)
        }),
      ),
      restart: a.boxes.restart.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          const box = await sessionBox(ctx, session, input.id)
          const next = await restartBox(ctx, box)
          await ctx.teamAudit(session.customer.id, "box.restarted", session.user.id, box.id)
          return toApiBox(ctx, next)
        }),
      ),
      backups: admin.boxes.backups.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          const box = await sessionBox(ctx, session, input.id)
          const backups = await listBackups(ctx, box)
          return backups.map((b) => ({ id: b.id, createdAt: iso(b.createdAt) }))
        }),
      ),
      restore: admin.boxes.restore.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          const box = await sessionBox(ctx, session, input.id)
          const restored = await restoreBox(ctx, box, input)
          await ctx.teamAudit(session.customer.id, "box.restored", session.user.id, box.id)
          return toApiBox(ctx, restored)
        }),
      ),
      retry: admin.boxes.retry.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          const box = await sessionBox(ctx, session, input.id)
          return toApiBox(ctx, await retryBox(ctx, box, input.confirmName))
        }),
      ),
      delete: admin.boxes.delete.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          const box = await sessionBox(ctx, session, input.id)
          await deleteBox(ctx, box, input.confirmName)
          await ctx.teamAudit(session.customer.id, "box.deleted", session.user.id, box.id)
          return { ok: true }
        }),
      ),
      setAccess: admin.boxes.setAccess.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          const box = await sessionBox(ctx, session, input.id)
          await setBoxAccess(ctx, session, box.id, input.members)
          return toApiBox(ctx, await sessionBox(ctx, session, box.id))
        }),
      ),
      openUrl: a.boxes.openUrl.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          const box = await sessionBox(ctx, session, input.id)
          const opened = await openUrl(ctx, box, session, input.page, input.autonomy)
          await ctx.teamAudit(session.customer.id, "box.opened", session.user.id, box.id)
          return opened
        }),
      ),
    },

    billing: {
      get: admin.billing.get.handler(({ context: { ctx, session } }) =>
        guard(() => getBilling(ctx, session.customer)),
      ),
      history: admin.billing.history.handler(({ context: { ctx, session } }) =>
        guard(() => getHistory(ctx, session.customer)),
      ),
      checkout: admin.billing.checkout.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          await limit(ctx, "checkout", session)
          if (input.voucher) await limit(ctx, "voucher", session)
          return createCheckout(ctx, session.user, session.customer, input.boxId, input.voucher)
        }),
      ),
      voucher: admin.billing.voucher.handler(({ input, context: { ctx, session } }) =>
        guard(async () => {
          await limit(ctx, "voucher", session)
          return findVoucher(ctx, session.customer, input.code)
        }),
      ),
      portal: admin.billing.portal.handler(({ input, context: { ctx, session } }) =>
        guard(() => createPortal(ctx, session.customer, input)),
      ),
      keep: admin.billing.keep.handler(({ input, context: { ctx, session } }) =>
        guard(async () =>
          toApiBox(ctx, await keepSubscription(ctx, session.customer, input.boxId)),
        ),
      ),
    },
  })
})()
