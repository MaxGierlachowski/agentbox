import { oc } from "@orpc/contract"
import { z } from "zod"
import { BillingStatus, Box, CreateBox, Me } from "./domain"

const get = () => oc.route({ method: "GET" })
const Ok = z.object({ ok: z.boolean() })
const ById = z.object({ id: z.string().min(1) })

/**
 * The panel API on `app.<domain>/api/rpc`. Every procedure needs a session cookie.
 *
 * Plain Hono routes outside this contract: `POST /api/box/callback` (boxes report with their
 * bearer token), `/healthz`, and later the sign-in flows (C2) and Stripe webhooks (C4).
 */
export const contract = {
  auth: {
    me: get().output(Me),
    logout: oc.output(Ok),
  },
  boxes: {
    list: get().output(z.array(Box)),
    get: get().input(ById).output(Box),
    create: oc.input(CreateBox).output(Box),
    start: oc.input(ById).output(Box),
    stop: oc.input(ById).output(Box),
    delete: oc.input(ById).output(Box),
    /** Where "Open" goes: the box behind the edge. Only for a ready box. */
    open: oc.input(ById).output(z.object({ url: z.url() })),
  },
  billing: {
    status: get().output(BillingStatus),
  },
}

export type Contract = typeof contract
