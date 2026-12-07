import { oc } from "@orpc/contract"
import { z } from "zod"
import { BillingStatus, Box, CreateBox, Me, NextPath } from "./domain"

const get = () => oc.route({ method: "GET" })
const Ok = z.object({ ok: z.boolean() })
const ById = z.object({ id: z.string().min(1) })
/** A page outside the panel the browser goes to next (Stripe Checkout or Portal). */
const Redirect = z.object({ url: z.url() })

/**
 * The panel API on `app.<domain>/api/rpc`. Every procedure needs a session cookie.
 *
 * Plain Hono routes outside this contract: `POST /api/box/callback` (boxes report with their
 * bearer token), `/healthz`, the edge login hop (`GET /api/edge/authorize`), the GitHub sign-in
 * (`GET /api/auth/github/start?next=<path>` and its callback), the magic link landing (C2) and
 * Stripe webhooks (C4).
 *
 * Sign-in starts at the panel's `/sign-in/?next=<path>`; both flows end on `next` (checked with
 * `safeNext`, "/" otherwise). Failed sign-ins return to `/sign-in/?error=<code>`.
 */
export const contract = {
  auth: {
    me: get().output(Me),
    /**
     * Mails a single-use sign-in link that ends on `next`. Answers ok for any address (no
     * account probing).
     */
    requestLink: oc.input(z.object({ email: z.email(), next: NextPath.optional() })).output(Ok),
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
    open: oc.input(ById).output(Redirect),
  },
  billing: {
    status: get().output(BillingStatus),
    /** Stripe Checkout for the subscription (7 day trial, card required). */
    checkout: oc.output(Redirect),
    /** Stripe Customer Portal: card, invoices, cancel. */
    portal: oc.output(Redirect),
  },
}

export type Contract = typeof contract
