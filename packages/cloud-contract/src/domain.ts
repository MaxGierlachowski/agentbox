import { z } from "zod"

import {
  BOX_SLUG,
  type BoxSize as BoxSizeId,
  LOCATION_IDS,
  type Location as LocationId,
  SIZE_IDS,
} from "./constants"

export {
  BOX_SLUG,
  LOCATIONS,
  MAX_BOXES,
  MAX_TRIAL_BOXES,
  SIZES,
  TRIAL_DAYS,
} from "./constants"

/** Box names become `<slug>.box.<domain>`: lowercase, 3 to 32 chars, no leading or trailing dash. */
export const BoxSlug = z.string().regex(BOX_SLUG, "3 to 32 characters: a to z, 0 to 9 and dashes")

export const Location = z.enum(LOCATION_IDS)
export type Location = LocationId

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
})
export type BoxSubscription = z.infer<typeof BoxSubscription>

export const Box = z.object({
  id: z.string(),
  name: BoxSlug,
  host: z.string(),
  location: Location,
  size: BoxSize,
  state: BoxState,
  desiredState: z.enum(["running", "stopped", "deleted"]),
  version: z.string().nullable(),
  createdAt: z.iso.datetime(),
  readyAt: z.iso.datetime().nullable(),
  /** Since when the box runs without a break; null while it does not. */
  upSince: z.iso.datetime().nullable(),
  lastSeenAt: z.iso.datetime().nullable(),
  setup: SetupCheck,
  /**
   * What went wrong. In state failed the build stopped and needs `retry`; in any other state we
   * keep trying on our own. Never contains provider internals or secrets.
   */
  error: z.string().nullable(),
  /** The box runs and can be opened from the panel. */
  openable: z.boolean(),
  subscription: BoxSubscription,
})
export type Box = z.infer<typeof Box>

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
  /** What the box installs right now, e.g. "Google Chrome". */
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
export const NextStep = z.enum(["verify-email", "new-box", "checkout", "provisioning", "boxes"])

export const Me = z.object({
  user: User,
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
})
export type BoxCallback = z.infer<typeof BoxCallback>

/** The same callback while a new box still installs: the step it is at. */
export const BoxInstallStep = z.object({
  box_id: z.string(),
  step: z.string().regex(/^[A-Za-z0-9 .,()+-]{1,80}$/),
})

/** What a box may post to `/api/box/callback`. */
export const BoxReport = z.union([BoxInstallStep, BoxCallback])
