import { oc } from "@orpc/contract"
import { z } from "zod"
import {
  Autonomy,
  Backend,
  BackendId,
  Backup,
  Billing,
  BillingHistory,
  Box,
  BoxPage,
  BoxProgress,
  BoxSize,
  BoxSlug,
  Location,
  Me,
  MemberRole,
  Session,
  TeamActivity,
  TeamName,
  TeamPeople,
  Voucher,
  VoucherCode,
} from "./domain"
import { ConnectConfirm, ConnectRequest } from "./signin"
import { Template, TemplateInput } from "./templates"

const Ok = z.object({ ok: z.boolean() })
const Id = z.object({ id: z.string() })
const get = () => oc.route({ method: "GET" })

/**
 * The Agentbox Cloud API, served by the Worker under `/api/rpc` (oRPC, POST JSON, session cookie).
 *
 * Plain Hono routes outside this contract (they set cookies, take raw bodies or bearer tokens):
 * - `GET  /api/auth/sign-in?mode=&next=`             redirect to Logto (sign in or sign up)
 * - `GET  /api/auth/callback`                         Logto redirect target, sets the session
 * - `POST /api/auth/logout`                           ends the session, returns Logto's end session URL
 * - `POST /api/logto/webhook`                         Logto webhook signature (User.Deleted, User.Data.Updated)
 * - `GET  /api/auth/session`                          `{ signedIn }`, always 200
 * - `POST /api/dev/start-trial`                       development only, 404 in production
 * - `POST /api/stripe/webhook`                        Stripe signature
 * - `GET  /api/billing/return?box=&session_id=&flow=`  back from Stripe, applies it, redirects to the panel
 * - `GET  /from-box?box=&to=`                       from a box to its team's boxes, access, billing, a new box or the account
 * - `POST /api/box/callback`                          per box bearer token
 * - `GET  /api/edge/access?box=&user=`               asked by the edge: may this user still open the box
 * - `GET  /api/edge/box?host=`                       asked by the edge: the box at this host, for people only it knows
 * - `GET  /.well-known/agentbox`, `POST /api/signin`, `/api/signin/start`, `/api/signin/finish`
 *                                                     sign in of the apps, see `./signin.ts`
 * - `GET  /api/healthz`
 * - `GET  /api/config`                                public settings (PublicConfig)
 *
 * Request and response bodies of these routes are in `./http.ts`.
 */
export const cloudContract = {
  me: get().output(Me),
  account: {
    update: oc.input(z.object({ name: z.string().min(1).max(80) })).output(Ok),
    sessions: get().output(z.array(Session)),
    revokeSession: oc.input(Id).output(Ok),
    revokeOtherSessions: oc.output(Ok),
    /**
     * Deletes the Logto user, cancels the subscription, destroys boxes, deletes personal data.
     * Needs the typed email.
     */
    delete: oc.input(z.object({ confirmEmail: z.string() })).output(Ok),
  },
  /** An app that signs in in the browser, on the page `/connect`. */
  connect: {
    get: get()
      .input(z.object({ id: z.string().max(100) }))
      .output(ConnectRequest),
    confirm: oc.input(ConnectConfirm).output(Ok),
  },
  team: {
    people: get().output(TeamPeople),
    rename: oc.input(z.object({ name: TeamName })).output(Ok),
    /** Inviting an address again renews the invitation. `emailed` is false when we sent nothing. */
    invite: oc
      .input(z.object({ email: z.email("Enter a valid email address."), role: MemberRole }))
      .output(z.object({ emailed: z.boolean() })),
    revokeInvite: oc.input(Id).output(Ok),
    setRole: oc.input(z.object({ userId: z.string(), role: MemberRole })).output(Ok),
    /** Removes somebody, or yourself to leave the team. */
    remove: oc.input(z.object({ userId: z.string() })).output(Ok),
    /** Who did what lately. Admins only. */
    activity: get().output(z.array(TeamActivity)),
    /** Works in another team of the user from now on, in this browser. */
    switch: oc.input(Id).output(Ok),
    /** Joins the team and switches to it. */
    accept: oc.input(Id).output(Ok),
    decline: oc.input(Id).output(Ok),
  },
  /** The team's own templates; the ready made ones are in `READY_TEMPLATES`. */
  templates: {
    list: get().output(z.array(Template)),
    /** With an id it changes that template. Boxes keep the copy they were built with. */
    save: oc.input(TemplateInput.extend({ id: z.string().optional() })).output(Template),
    delete: oc.input(Id).output(Ok),
  },
  boxes: {
    list: get().output(z.array(Box)),
    /** Where this user may order boxes, the default first. Empty: nowhere right now. */
    backends: get().output(z.array(Backend)),
    get: get().input(Id).output(Box),
    progress: get().input(Id).output(BoxProgress),
    checkName: get()
      .input(z.object({ name: z.string().max(64) }))
      .output(
        z.object({
          available: z.boolean(),
          reason: z.string().nullable(),
          suggestion: z.string().nullable(),
        }),
      ),
    /** Creates the box in state requested. Provisioning starts once the subscription is trialing or active. */
    create: oc
      .input(
        z.object({
          name: BoxSlug,
          /** Left out: the default backend. */
          backend: BackendId.optional(),
          location: Location,
          size: BoxSize,
          /** A ready made template or one of the team; null for an empty box. */
          templateId: z.string().nullable().default(null),
        }),
      )
      .output(Box),
    start: oc.input(Id).output(Box),
    stop: oc.input(Id).output(Box),
    /** Switches a running box off and on again, by force when it no longer reacts. */
    restart: oc.input(Id).output(Box),
    /**
     * Builds a failed box again on a new server. A box that was ready before (`readyAt`) loses its
     * disk that way, so it needs the typed name.
     */
    retry: oc.input(Id.extend({ confirmName: z.string().optional() })).output(Box),
    /** Daily backups of the whole disk, newest first. */
    backups: get().input(Id).output(z.array(Backup)),
    /** Overwrites the disk with a backup and starts the box. Needs the typed name. */
    restore: oc.input(Id.extend({ backupId: z.string(), confirmName: z.string() })).output(Box),
    /** Also ends the subscription of the box right away. */
    delete: oc.input(Id.extend({ confirmName: z.string() })).output(Ok),
    /** Limits the box to some members, or opens it to the whole team again (null). Admins only. */
    setAccess: oc.input(Id.extend({ members: z.array(z.string()).max(50).nullable() })).output(Box),
    /**
     * URL of the box itself ("Open") or one of its pages. Until the setup is done, every page leads
     * to the setup ("Finish setup"). `autonomy` counts only there.
     */
    openUrl: get()
      .input(Id.extend({ page: BoxPage.optional(), autonomy: Autonomy.optional() }))
      .output(z.object({ url: z.string() })),
  },
  billing: {
    get: get().output(Billing),
    /** Invoices, cards and the sum paid, read from Stripe. */
    history: get().output(BillingHistory),
    /**
     * Stripe Checkout for a new box, or for one whose subscription ended (reactivation). With the
     * trial only while `Billing.trialAvailable` and without a voucher. Returns the Stripe URL.
     */
    checkout: oc
      .input(z.object({ boxId: z.string(), voucher: VoucherCode.optional() }))
      .output(z.object({ url: z.string() })),
    /** Looks up a voucher code before the checkout. */
    voucher: get()
      .input(z.object({ code: VoucherCode }))
      .output(Voucher),
    /**
     * Stripe's customer portal. `cancel` opens the cancellation of the box's subscription (needs
     * `boxId`), `payment_method` the card form, for one box or for all.
     */
    portal: oc
      .input(
        z
          .object({
            boxId: z.string().optional(),
            flow: z.enum(["cancel", "payment_method"]).optional(),
          })
          .default({}),
      )
      .output(z.object({ url: z.string() })),
    /** Takes back the cancellation of a box's subscription, as long as it still runs. */
    keep: oc.input(z.object({ boxId: z.string() })).output(Box),
  },
}

export type CloudContract = typeof cloudContract
