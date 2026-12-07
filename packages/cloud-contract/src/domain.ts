import { z } from "zod"

/** Box lifecycle (docs/plan/cloud.md §4). */
export const BoxState = z.enum([
  "requested",
  "provisioning",
  "booting",
  "converging",
  "ready",
  "stopped",
  "failed",
  "destroying",
  "deleted",
])
export type BoxState = z.infer<typeof BoxState>

export const DesiredState = z.enum(["running", "stopped", "deleted"])
export type DesiredState = z.infer<typeof DesiredState>

/** Fixed sizes, never free form (ADR 0015). The provider maps them to server types. */
export const BOX_SIZES = {
  standard: { label: "Standard", vcpu: 4, memoryGb: 8, diskGb: 80 },
} as const
export const BoxSize = z.enum(["standard"])
export type BoxSize = z.infer<typeof BoxSize>

/** Hetzner Cloud EU locations: Falkenstein, Nuremberg, Helsinki. */
export const BOX_LOCATIONS = {
  fsn1: "Falkenstein",
  nbg1: "Nuremberg",
  hel1: "Helsinki",
} as const
export const BoxLocation = z.enum(["fsn1", "nbg1", "hel1"])
export type BoxLocation = z.infer<typeof BoxLocation>

export const Box = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  size: BoxSize,
  location: BoxLocation,
  state: BoxState,
  desiredState: DesiredState,
  /** Set when the box failed; shown to the customer. */
  lastError: z.string().nullable(),
  agentboxVersion: z.string().nullable(),
  healthy: z.boolean().nullable(),
  onboardingComplete: z.boolean(),
  lastSeenAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
})
export type Box = z.infer<typeof Box>

export const BoxName = z.string().trim().min(1).max(60)

export const CreateBox = z.object({
  name: BoxName,
  location: BoxLocation.default("fsn1"),
  size: BoxSize.default("standard"),
})
export type CreateBox = z.infer<typeof CreateBox>

/**
 * Where to go after sign-in: a path on the panel's own origin (one leading "/", not "//", no
 * scheme, backslash or control characters), e.g. `/api/edge/authorize?box=…` from the edge.
 * Anything else is null, so callers fall back to "/".
 */
export function safeNext(next: string | null | undefined): string | null {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting them is the point
  if (!next?.startsWith("/") || next.startsWith("//") || /[\\\u0000-\u001f\u007f]/.test(next))
    return null
  const base = "https://panel.invalid"
  const url = new URL(next, base)
  return url.origin === base ? `${url.pathname}${url.search}${url.hash}` : null
}

export const NextPath = z
  .string()
  .max(2048)
  .refine((v) => safeNext(v) !== null, "not a path on this site")

export const Me = z.object({
  id: z.string(),
  email: z.email(),
  name: z.string().nullable(),
  /** An operator (ADMIN_EMAILS): the panel shows the admin view. */
  admin: z.boolean().optional(),
})
export type Me = z.infer<typeof Me>

export const SubscriptionStatus = z.enum([
  "trialing",
  "active",
  "past_due",
  "suspended",
  "canceled",
])

export const BillingStatus = z.object({
  /** Null until the customer went through Checkout. */
  subscription: SubscriptionStatus.nullable(),
  trialEndsAt: z.iso.datetime().nullable(),
  currentPeriodEnd: z.iso.datetime().nullable(),
  /** Whether boxes may run and be started (trialing, active, past_due in its grace period). */
  canRunBoxes: z.boolean(),
  /** Whether Checkout would start with a free trial. */
  trialAvailable: z.boolean(),
  /** past_due: when boxes stop unless the payment goes through (the banner). */
  suspendsAt: z.iso.datetime().nullable(),
  /** suspended or canceled: when the stopped boxes and their disks are deleted. */
  deletesAt: z.iso.datetime().nullable(),
  boxQuota: z.number().int(),
  boxesUsed: z.number().int(),
})
export type BillingStatus = z.infer<typeof BillingStatus>

/** What an operator sees of a customer (admin view). */
export const AdminCustomer = z.object({
  userId: z.string(),
  email: z.email(),
  name: z.string().nullable(),
  createdAt: z.iso.datetime(),
  subscription: SubscriptionStatus.nullable(),
  suspended: z.boolean(),
  trialUsed: z.boolean(),
  /** Boxes that are not deleted. */
  boxes: z.number().int(),
})
export type AdminCustomer = z.infer<typeof AdminCustomer>

export const AdminCustomerDetail = z.object({
  customer: AdminCustomer,
  boxes: z.array(Box),
  /** The newest 100 events across the customer's boxes. */
  events: z.array(
    z.object({
      boxId: z.string(),
      at: z.iso.datetime(),
      kind: z.string(),
      fromState: z.string().nullable(),
      toState: z.string().nullable(),
      message: z.string().nullable(),
    }),
  ),
})
export type AdminCustomerDetail = z.infer<typeof AdminCustomerDetail>
