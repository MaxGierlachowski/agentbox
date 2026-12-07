import { implement, ORPCError } from "@orpc/server"
import { contract } from "@workspace/cloud-contract"
import {
  BoxError,
  boxesUsed,
  boxQuota,
  createBox,
  customerFor,
  listBoxes,
  openUrl,
  ownBox,
  setDesired,
  subscriptionOf,
  toBox,
} from "../boxes/service"
import type { Deps } from "../deps"
import { revokeSession, type User } from "./session"

export interface RpcContext {
  user: User | null
  sessionToken: string | undefined
  /** Cookies to set on the response (logout). */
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
    if (err instanceof BoxError) throw new ORPCError(err.code, { message: err.message })
    throw err
  }
}

/** Placeholder until sign-in (C2) and billing (C4) implement the procedure. */
const notYet = () => {
  throw new ORPCError("NOT_IMPLEMENTED", { status: 501, message: "Not available yet." })
}

export function createRouter(d: Deps, clearCookie: string) {
  const a = os.use(authed)
  return os.router({
    auth: {
      me: a.auth.me.handler(({ context: { user } }) => ({
        id: user.id,
        email: user.email,
        name: user.name,
      })),
      requestLink: os.auth.requestLink.handler(notYet),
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
      status: a.billing.status.handler(async ({ context }) => {
        const customer = await customerFor(d, context.user.id)
        const sub = await subscriptionOf(d, customer.id)
        return {
          subscription: sub?.status ?? null,
          trialEndsAt: sub?.trialEnd?.toISOString() ?? null,
          boxQuota: boxQuota(sub?.status ?? null),
          boxesUsed: await boxesUsed(d.db, customer.id),
        }
      }),
      checkout: a.billing.checkout.handler(notYet),
      portal: a.billing.portal.handler(notYet),
    },
  })
}

export type CloudRouter = ReturnType<typeof createRouter>
