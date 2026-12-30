import { z } from "zod"

import {
  BACKEND_IDS,
  type BackendId as BackendIdType,
  BOX_SLUG,
  type BoxSize as BoxSizeId,
  LOCATION_IDS,
  type Location as LocationId,
  SIZE_IDS,
} from "./constants"

export {
  BACKEND_NAMES,
  BOX_SLUG,
  LOCATIONS,
  MAX_BOXES,
  MAX_TEAM_MEMBERS,
  MAX_TEMPLATES,
  MAX_TRIAL_BOXES,
  SIZES,
  TRIAL_DAYS,
} from "./constants"

/** Box names become `<slug>.box.<domain>`: lowercase, 3 to 32 chars, no leading or trailing dash. */
export const BoxSlug = z.string().regex(BOX_SLUG, "3 to 32 characters: a to z, 0 to 9 and dashes")

export const Location = z.enum(LOCATION_IDS)
export type Location = LocationId

export const BackendId = z.enum(BACKEND_IDS)
export type BackendId = BackendIdType

/** A backend the user may order boxes on. */
export const Backend = z.object({
  id: BackendId,
  /** At least one; the first is preselected. */
  locations: z.array(Location),
})
export type Backend = z.infer<typeof Backend>

export const BoxSize = z.enum(SIZE_IDS)
export type BoxSize = BoxSizeId

export const BoxState = z.enum([
  "requested",
  "provisioning",
  "booting",
  "converging",
  "ready",
  "stopped",
  "suspended",
  "failed",
  "destroying",
  "deleted",
])
export type BoxState = z.infer<typeof BoxState>

export const SubscriptionStatus = z.enum([
  "none",
  "incomplete",
  "trialing",
  "active",
  "past_due",
  "canceled",
  "unpaid",
])
export type SubscriptionStatus = z.infer<typeof SubscriptionStatus>

export const User = z.object({
  id: z.string(),
  /** As Logto verified it; a strict pattern would refuse addresses like jürgen@example.com. */
  email: z.string(),
  name: z.string(),
  emailVerified: z.boolean(),
  createdAt: z.iso.datetime(),
})
export type User = z.infer<typeof User>

export const Billing = z.object({
  status: SubscriptionStatus,
  trialEndsAt: z.iso.datetime().nullable(),
  currentPeriodEnd: z.iso.datetime().nullable(),
  cancelAtPeriodEnd: z.boolean(),
  /** false when Stripe keys are missing on the server: the UI shows "Billing not configured". */
  configured: z.boolean(),
  /** The next checkout starts with a free trial; otherwise it charges right away. */
  trialAvailable: z.boolean(),
  /** The card already had a trial with another account, so ours was canceled. */
  trialRefused: z.boolean(),
})
export type Billing = z.infer<typeof Billing>

/** A voucher code and what it makes of the price. It takes the place of the free trial. */
export const Voucher = z.object({
  code: z.string(),
  /** once: the first month. repeating: the first `months`. */
  duration: z.enum(["once", "repeating", "forever"]),
  months: z.number().int().nullable(),
  /** The price per month with the voucher. */
  todayCents: z.number().int(),
})
export type Voucher = z.infer<typeof Voucher>

export const VoucherCode = z.string().trim().min(1).max(100)

/** What was paid so far, as Stripe has it. Amounts are euro cents. */
export const BillingHistory = z.object({
  /** Everything paid minus refunds. */
  paidCents: z.number().int(),
  /** Newest first, without the empty ones of trials. */
  invoices: z.array(
    z.object({
      id: z.string(),
      number: z.string().nullable(),
      createdAt: z.iso.datetime(),
      /** Name of the box it is for. */
      box: z.string().nullable(),
      totalCents: z.number().int(),
      status: z.enum(["open", "paid", "uncollectible", "void"]),
      /** Stripe's page of the invoice, with the PDF. */
      url: z.string().nullable(),
    }),
  ),
  /** The card each box is paid with. */
  cards: z.array(
    z.object({
      boxId: z.string(),
      brand: z.string(),
      last4: z.string(),
      expMonth: z.number().int(),
      expYear: z.number().int(),
    }),
  ),
})
export type BillingHistory = z.infer<typeof BillingHistory>

export const SetupCheck = z.object({
  claimed: z.boolean(),
  aiConnected: z.boolean(),
  onboardingComplete: z.boolean(),
})

/** The subscription that pays for one box. */
export const BoxSubscription = z.object({
  status: SubscriptionStatus,
  trialEndsAt: z.iso.datetime().nullable(),
  currentPeriodEnd: z.iso.datetime().nullable(),
  cancelAtPeriodEnd: z.boolean(),
  /** past_due: the box is powered off then unless the payment arrives. */
  powerOffAt: z.iso.datetime().nullable(),
  /** canceled or unpaid: the box and its disk are deleted then. */
  deletesAt: z.iso.datetime().nullable(),
  /** What the next charge costs with a voucher. null: the normal price. */
  nextChargeCents: z.number().int().nullable(),
})
export type BoxSubscription = z.infer<typeof BoxSubscription>

export const Backup = z.object({ id: z.string(), createdAt: z.iso.datetime() })
export type Backup = z.infer<typeof Backup>

export const Box = z.object({
  id: z.string(),
  name: BoxSlug,
  host: z.string(),
  backend: BackendId,
  location: Location,
  size: BoxSize,
  state: BoxState,
  desiredState: z.enum(["running", "stopped", "deleted"]),
  version: z.string().nullable(),
  /** Ids of the members who may use the box next to the admins; null for the whole team. */
  access: z.array(z.string()).nullable(),
  /** A newer release this box can update to. */
  update: z.string().nullable(),
  createdAt: z.iso.datetime(),
  readyAt: z.iso.datetime().nullable(),
  /** Since when the box runs without a break; null while it does not. */
  upSince: z.iso.datetime().nullable(),
  lastSeenAt: z.iso.datetime().nullable(),
  /** It should run, but has not reported for a while. */
  silent: z.boolean(),
  setup: SetupCheck,
  /**
   * What went wrong. In state failed the build stopped and needs `retry`; in any other state we
   * keep trying on our own. Never contains provider internals or secrets.
   */
  error: z.string().nullable(),
  /** The box runs and can be opened from the panel. */
  openable: z.boolean(),
  /** The box has a team of its own: what somebody may do is set there (`settings:members`). */
  membersInBox: z.boolean(),
  /** The provider saves this box every day and can bring back an earlier day. */
  backups: z.boolean(),
  subscription: BoxSubscription,
  /** What the box was set up from; null for an empty one. */
  template: z.object({ id: z.string(), name: z.string() }).nullable(),
})
export type Box = z.infer<typeof Box>

/** Pages of the box settings the panel links to. */
export const BOX_SETTINGS = [
  "overview",
  "ai",
  "code",
  "apps",
  "skills",
  "browser",
  "bot",
  "usage",
  "devices",
  "members",
  "about",
] as const
export type BoxSettings = (typeof BOX_SETTINGS)[number]

/** Where the panel may send somebody inside a box. Nothing else is accepted, so no open redirect. */
export const BoxPage = z.enum([
  "board",
  "setup",
  "settings",
  "update",
  ...BOX_SETTINGS.map((section) => `settings:${section}` as const),
])
export type BoxPage = z.infer<typeof BoxPage>

/**
 * How freely Ace works, chosen in the introduction; "off" goes on without Ace. A box that does not
 * know a value asks for it in its setup.
 */
export const Autonomy = z.enum(["cautious", "normal", "full", "off"])
export type Autonomy = z.infer<typeof Autonomy>

/** One line of the provisioning timeline (frame Cloud 4). */
export const BoxProgress = z.object({
  box: Box,
  steps: z.array(
    z.object({
      id: z.enum(["server", "boot", "install", "claim", "ready"]),
      label: z.string(),
      status: z.enum(["pending", "running", "done", "failed"]),
      at: z.iso.datetime().nullable(),
    }),
  ),
  /** What the box installs right now, in everyday words, e.g. "your browser". */
  installing: z.string().nullable(),
  /** Rough seconds left, null when unknown. */
  etaSeconds: z.number().int().nullable(),
})
export type BoxProgress = z.infer<typeof BoxProgress>

export const Session = z.object({
  id: z.string(),
  current: z.boolean(),
  userAgent: z.string(),
  createdAt: z.iso.datetime(),
  lastSeenAt: z.iso.datetime(),
})

/** Where the panel sends a signed-in user (frame flow: account, box, checkout, provisioning, panel). */
export const NextStep = z.enum([
  "verify-email",
  "new-box",
  "checkout",
  "provisioning",
  "boxes",
  "team",
])

/**
 * What somebody may do in a team. member: open, start and stop boxes. admin: also order and delete
 * boxes, billing and people. owner: the account that pays; there is exactly one.
 */
export const TeamRole = z.enum(["owner", "admin", "member"])
export type TeamRole = z.infer<typeof TeamRole>
/** The roles that can be given to somebody. */
export const MemberRole = TeamRole.exclude(["owner"])
export type MemberRole = z.infer<typeof MemberRole>

/** It goes into emails to people who do not know us yet, so it cannot look like a link. */
export const TeamName = z
  .string()
  .trim()
  .min(1, "Enter a name.")
  .max(40, "Use up to 40 characters.")
  .regex(/^[^/\\<>@:]*$/, "Use letters, numbers and spaces.")

export const Team = z.object({ id: z.string(), name: z.string(), role: TeamRole })
export type Team = z.infer<typeof Team>

export const TeamPeople = z.object({
  /** The owner first. */
  members: z.array(
    z.object({
      userId: z.string(),
      name: z.string(),
      email: z.string(),
      role: TeamRole,
      you: z.boolean(),
    }),
  ),
  /** Empty for members, who cannot invite. */
  invites: z.array(
    z.object({
      id: z.string(),
      email: z.string(),
      role: MemberRole,
      expiresAt: z.iso.datetime(),
    }),
  ),
})
export type TeamPeople = z.infer<typeof TeamPeople>

export const TeamAction = z.enum([
  "box.created",
  "box.opened",
  "box.started",
  "box.stopped",
  "box.restarted",
  "box.restored",
  "box.deleted",
  "box.access",
  "team.invited",
  "team.joined",
  "team.role",
  "team.removed",
])
export type TeamAction = z.infer<typeof TeamAction>

export const TeamActivity = z.object({
  id: z.number(),
  at: z.iso.datetime(),
  /** Name or address of who did it. */
  by: z.string(),
  action: TeamAction,
  /** Name of the box or person. */
  target: z.string().nullable(),
  /** The role, for invitations and role changes. */
  detail: z.string().nullable(),
})
export type TeamActivity = z.infer<typeof TeamActivity>

export const Me = z.object({
  user: User,
  /** The team this browser works in: boxes and billing are those of this team. */
  team: Team,
  /** Every team of the user, their own first. */
  teams: z.array(Team),
  /** Open invitations to other teams. */
  invites: z.array(
    z.object({ id: z.string(), team: z.string(), invitedBy: z.string(), role: MemberRole }),
  ),
  billing: Billing,
  next: NextStep,
  /** Box id for next = checkout | provisioning. */
  boxId: z.string().nullable(),
})
export type Me = z.infer<typeof Me>

/** Box to cloud callback body (ADR 0016). */
export const BoxCallback = z.object({
  box_id: z.string(),
  version: z.string().max(64),
  healthy: z.boolean(),
  onboarding_complete: z.boolean(),
  ai_connected: z.boolean().optional(),
  endpoint_id: z.string().max(128),
  /** The box accepts the edge from its cloud.toml. Boxes from before the edge do not send it. */
  edge_trusted: z.boolean().optional(),
  /** The setup runs in the app of the box (`/hermes/setup`). Older boxes set up in their console. */
  setup_in_app: z.boolean().optional(),
  /** Team members with a paired device (since 0.1.0-rc.11). */
  members: z.array(z.string().max(64)).max(100).optional(),
  /** The box mirrors the team: the answer then holds `people`. */
  members_in_box: z.boolean().optional(),
  /** Iroh endpoint ids that may connect to the box: the relay lets them in, too. */
  devices: z
    .array(z.string().regex(/^[0-9a-f]{64}$/))
    .max(500)
    .optional(),
  /** When the open pairing window of the box closes; null without one. */
  pairing_until: z.iso.datetime().nullable().optional(),
})
export type BoxCallback = z.infer<typeof BoxCallback>

/** Somebody who may use a box. The answer to the callback lists all of them, the owner included. */
export type BoxPerson = { id: string; name: string | null; email: string; role: TeamRole }

/** The same callback while a new box still installs: the step it is at. */
export const BoxInstallStep = z.object({
  box_id: z.string(),
  step: z.string().regex(/^[A-Za-z0-9 .,()+-]{1,80}$/),
})

/** What a box may post to `/api/box/callback`. */
export const BoxReport = z.union([BoxInstallStep, BoxCallback])
