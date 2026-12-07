import { implement, ORPCError } from "@orpc/server"
import { contract } from "@workspace/cloud-contract"
import type { CookieOptions } from "hono/utils/cookie"
import { serialize } from "hono/utils/cookie"
import { customerDetail, findCustomers, isAdmin, setSuspended } from "../admin"
import { AuthError, consumeLink, requestLink } from "../auth/link"
import { BillingError, billingStatus, openPortal, startCheckout } from "../billing/service"
import {
  BoxError,
  createBox,
  listBoxes,
  openUrl,
  ownBox,
  setDesired,
  toBox,
} from "../boxes/service"
import type { Deps } from "../deps"
import { safeNext } from "../edge/login"
import { createSession, revokeSession, SESSION_COOKIE, type User } from "./session"

export interface RpcContext {
  user: User | null
  sessionToken: string | undefined
  /** The client address (rate limits). */
  ip: string
  /** Cookies to set on the response (sign-in, logout). */
  setCookies: string[]
}

const os = implement(contract).$context<RpcContext>()

const authed = os.middleware(({ context, next }) => {
  if (!context.user) throw new ORPCError("UNAUTHORIZED")
  return next({ context: { user: context.user } })
})

/** Domain errors become typed oRPC errors; anything else stays a 500 without details. */
async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof BoxError || err instanceof BillingError || err instanceof AuthError)
      throw new ORPCError(err.code, { message: err.message })
    throw err
  }
}

/** `cookie`: the session cookie's attributes. */
export function createRouter(d: Deps, cookie: CookieOptions) {
  const a = os.use(authed)
  const admin = a.use(({ context, next }) => {
    if (!isAdmin(d, context.user.email)) throw new ORPCError("FORBIDDEN")
    return next()
  })
  const clearCookie = serialize(SESSION_COOKIE, "", { ...cookie, maxAge: 0 })
  return os.router({
    auth: {
      requestLink: os.auth.requestLink.handler(({ context, input }) =>
        guard(async () => {
          await requestLink(d, input.email, context.ip, input.next)
          return { ok: true }
        }),
      ),
      consumeLink: os.auth.consumeLink.handler(async ({ context, input }) => {
        const user = await consumeLink(d, input.token)
        if (!user)
          throw new ORPCError("BAD_REQUEST", {
            message: "This sign-in link is used up or has expired.",
          })
        const session = await createSession(d, user.id)
        context.setCookies.push(
          serialize(SESSION_COOKIE, session.token, { ...cookie, maxAge: session.maxAge }),
        )
        d.log.info("auth.signed_in", { user_id: user.id, via: "link" })
        return { next: safeNext(input.next) ?? "/" }
      }),
      me: a.auth.me.handler(({ context: { user } }) => ({
        id: user.id,
        email: user.email,
        name: user.name,
        admin: isAdmin(d, user.email),
      })),
      logout: os.auth.logout.handler(async ({ context }) => {
        if (context.sessionToken) await revokeSession(d, context.sessionToken)
        context.setCookies.push(clearCookie)
        return { ok: true }
      }),
    },
    boxes: {
      list: a.boxes.list.handler(async ({ context }) =>
        (await listBoxes(d, context.user.id)).map(toBox),
      ),
      get: a.boxes.get.handler(({ context, input }) =>
        guard(async () => toBox(await ownBox(d, context.user.id, input.id))),
      ),
      create: a.boxes.create.handler(({ context, input }) =>
        guard(async () => toBox(await createBox(d, context.user.id, input))),
      ),
      start: a.boxes.start.handler(({ context, input }) =>
        guard(async () => toBox(await setDesired(d, context.user.id, input.id, "running"))),
      ),
      stop: a.boxes.stop.handler(({ context, input }) =>
        guard(async () => toBox(await setDesired(d, context.user.id, input.id, "stopped"))),
      ),
      delete: a.boxes.delete.handler(({ context, input }) =>
        guard(async () => toBox(await setDesired(d, context.user.id, input.id, "deleted"))),
      ),
      open: a.boxes.open.handler(({ context, input }) =>
        guard(async () => ({ url: await openUrl(d, context.user.id, input.id) })),
      ),
    },
    billing: {
      status: a.billing.status.handler(({ context }) => billingStatus(d, context.user)),
      checkout: a.billing.checkout.handler(({ context, input }) =>
        guard(async () => ({ url: await startCheckout(d, context.user, input.size) })),
      ),
      portal: a.billing.portal.handler(({ context }) =>
        guard(async () => ({ url: await openPortal(d, context.user.id) })),
      ),
    },
    admin: {
      customers: admin.admin.customers.handler(({ input }) => findCustomers(d, input.query)),
      customer: admin.admin.customer.handler(({ input }) =>
        guard(() => customerDetail(d, input.userId)),
      ),
      suspend: admin.admin.suspend.handler(({ context, input }) =>
        guard(() => setSuspended(d, context.user, input.userId, input.suspended, input.reason)),
      ),
    },
  })
}

export type CloudRouter = ReturnType<typeof createRouter>
