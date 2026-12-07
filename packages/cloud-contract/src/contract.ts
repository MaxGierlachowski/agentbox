import { oc } from "@orpc/contract"
import { z } from "zod"
import {
  AdminCustomer,
  AdminCustomerDetail,
  BillingStatus,
  Box,
  BoxSize,
  CreateBox,
  Me,
} from "./domain"

const get = () => oc.route({ method: "GET" })
const Ok = z.object({ ok: z.boolean() })
const ById = z.object({ id: z.string().min(1) })

/**
 * The panel API on `app.<domain>/api/rpc`. Every procedure but `auth.requestLink`,
 * `auth.consumeLink` and `auth.logout` needs a session cookie.
 *
 * Plain Hono routes outside this contract: `POST /api/box/callback` (boxes report with their
 * bearer token), `/healthz`, the edge login hop (`GET /api/edge/authorize`), the GitHub sign-in
 * redirects (`GET /api/auth/github?next=`, `GET /api/auth/github/callback`) and
 * `POST /api/stripe/webhook`.
 *
 * Sign-in starts on the panel's `/sign-in/?next=<path>` and ends on `next` (only a path on this
 * origin, see `safeNext`; "/" otherwise). Failed sign-ins land on `/?auth_error=<code>`.
 */
export const contract = {
  auth: {
    /**
     * Mails a sign-in link (15 minutes, single use). Answers the same whether or not the address
     * has an account; TOO_MANY_REQUESTS when this client asked too often.
     */
    requestLink: oc
      .input(
        z.object({
          email: z.string().trim().pipe(z.email().max(254)),
          /** Same-origin path the link returns to after sign-in (e.g. from `/sign-in?next=`). */
          next: z.string().max(2048).optional(),
        }),
      )
      .output(Ok),
    /**
     * Uses a mailed link up and sets the session cookie. The mail points to the panel's
     * `/sign-in/confirm/?token=&next=` page, which calls this after a click, so mail scanners that
     * open links cannot burn it. Answers where to go (`next` if safe, else "/"); BAD_REQUEST when
     * the link is unknown, used or expired.
     */
    consumeLink: oc
      .input(z.object({ token: z.string().min(1).max(256), next: z.string().max(2048).optional() }))
      .output(z.object({ next: z.string() })),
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
    /** Stripe Checkout for a subscription (7 day trial when the customer may have one). */
    checkout: oc
      .input(z.object({ size: BoxSize.default("standard") }))
      .output(z.object({ url: z.url() })),
    /** The Stripe Customer Portal (payment method, invoices, cancel). */
    portal: oc.output(z.object({ url: z.url() })),
  },
  /** Operators only (ADMIN_EMAILS); FORBIDDEN for everyone else. */
  admin: {
    customers: get()
      .input(z.object({ query: z.string().trim().max(254).default("") }))
      .output(z.array(AdminCustomer)),
    customer: get()
      .input(z.object({ userId: z.string().min(1) }))
      .output(AdminCustomerDetail),
    /** Suspending stops the customer's boxes and blocks starts and trials; lifting does neither. */
    suspend: oc
      .input(
        z.object({
          userId: z.string().min(1),
          suspended: z.boolean(),
          reason: z.string().trim().min(3).max(500),
        }),
      )
      .output(AdminCustomer),
  },
}

export type Contract = typeof contract
