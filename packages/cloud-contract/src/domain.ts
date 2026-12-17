import { z } from "zod"

/** Box names become `<slug>.box.<domain>`: lowercase, 3 to 32 chars, no leading or trailing dash. */
export const BoxSlug = z
  .string()
  .regex(/^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/, "3 to 32 characters: a to z, 0 to 9 and dashes")

export const Location = z.enum(["fsn1", "nbg1", "hel1"])
export type Location = z.infer<typeof Location>

export const LOCATIONS: Record<Location, { city: string; country: string }> = {
  fsn1: { city: "Falkenstein", country: "DE" },
  nbg1: { city: "Nuremberg", country: "DE" },
  hel1: { city: "Helsinki", country: "FI" },
}

export const BoxSize = z.enum(["standard", "lite"])
export type BoxSize = z.infer<typeof BoxSize>

export const SIZES: Record<
  BoxSize,
  { vcpu: number; ramGb: number; diskGb: number; priceEur: number; available: boolean }
> = {
  standard: { vcpu: 4, ramGb: 8, diskGb: 80, priceEur: 29, available: true },
  lite: { vcpu: 2, ramGb: 4, diskGb: 40, priceEur: 15, available: false },
}

export const TRIAL_DAYS = 7
export const MAX_BOXES = 3
export const MAX_TRIAL_BOXES = 1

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
  email: z.email(),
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
})
export type Billing = z.infer<typeof Billing>

export const SetupCheck = z.object({
  claimed: z.boolean(),
  aiConnected: z.boolean(),
  onboardingComplete: z.boolean(),
})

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
  lastSeenAt: z.iso.datetime().nullable(),
  setup: SetupCheck,
  /** Set while state is failed. Never contains provider internals or secrets. */
  error: z.string().nullable(),
  /** false until the edge exists: "Open" is disabled with a note. */
  openable: z.boolean(),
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
  /** Rough seconds left, null when unknown. */
  etaSeconds: z.number().int().nullable(),
})
export type BoxProgress = z.infer<typeof BoxProgress>

export const Passkey = z.object({
  id: z.string(),
  label: z.string(),
  createdAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime().nullable(),
})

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
})
export type BoxCallback = z.infer<typeof BoxCallback>
