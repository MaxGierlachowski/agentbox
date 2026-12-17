import type { BoxProgress, BoxState, SubscriptionStatus } from "@workspace/cloud-contract"
import type { boxes, subscriptions } from "@workspace/cloud-db"
import type { ServerStatus } from "../provider/types"

export type BoxRow = typeof boxes.$inferSelect
export type SubscriptionRow = typeof subscriptions.$inferSelect
export type JobKind = "create" | "start" | "stop" | "destroy"

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

export const PAST_DUE_GRACE_MS = 7 * DAY
export const CANCELED_RETENTION_MS = 30 * DAY
export const PROVISION_TIMEOUT_MS = 10 * MINUTE
export const SETUP_TIMEOUT_MS = 20 * MINUTE

/**
 * What the subscription allows for a box (cloud.md §4): `run` for trialing and active (and
 * past_due during the grace period), `suspend` once billing stopped, `none` before checkout.
 */
export type Entitlement = "run" | "suspend" | "none"

export function entitlement(
  sub: Pick<SubscriptionRow, "status" | "statusChangedAt"> | null | undefined,
  now: number,
  abuse = false,
): Entitlement {
  if (!sub) return "none"
  switch (sub.status as SubscriptionStatus) {
    case "trialing":
      return abuse ? "suspend" : "run"
    case "active":
      return "run"
    case "past_due":
      return now - sub.statusChangedAt < PAST_DUE_GRACE_MS ? "run" : "suspend"
    case "canceled":
    case "unpaid":
      return "suspend"
    default:
      return "none"
  }
}

/** One reconcile decision: a state change, a provider job, or both. */
export interface Plan {
  state?: BoxState
  job?: { kind: JobKind; target?: BoxState }
  error?: string
}

export interface PlanInput {
  box: Pick<BoxRow, "state" | "desiredState" | "providerServerId" | "stateChangedAt">
  entitlement: Entitlement
  /** Observed provider server, undefined when not looked up, null when it does not exist. */
  server: { status: ServerStatus } | null | undefined
  now: number
}

export const FAILED_MESSAGES = {
  create: "We could not create your server. Press Retry, or contact support if it keeps failing.",
  start: "We could not start your box. Press Retry, or contact support if it keeps failing.",
  stop: "We could not stop your box. Press Retry, or contact support if it keeps failing.",
  destroy: "We could not remove the old server. Contact support.",
  vanished: "The server of this box disappeared. Press Retry to build it again.",
  provisionTimeout: "Creating the server took too long. Press Retry to try again.",
  setupTimeout: "The box did not finish setting up in time. Press Retry to build it again.",
} as const

const TRANSIENT: BoxState[] = ["provisioning", "booting", "converging"]
const HAS_SERVER: BoxState[] = [
  "provisioning",
  "booting",
  "converging",
  "ready",
  "stopped",
  "suspended",
]

/** Pure state machine: desired vs observed state to the next step. Never touches I/O. */
export function planBox({ box, entitlement: ent, server, now }: PlanInput): Plan {
  const state = box.state as BoxState
  const age = now - box.stateChangedAt

  if (box.desiredState === "deleted") {
    if (state === "deleted") return {}
    if (box.providerServerId)
      return state === "destroying"
        ? { job: { kind: "destroy" } }
        : { state: "destroying", job: { kind: "destroy" } }
    return { state: "deleted" }
  }
  if (state === "failed" || state === "deleted" || state === "destroying") return {}

  if (state === "requested") {
    if (box.providerServerId) return { job: { kind: "destroy" } }
    return ent === "run" ? { state: "provisioning", job: { kind: "create" } } : {}
  }

  if (!HAS_SERVER.includes(state)) return {}

  // Billing stopped: power off and keep the disk.
  if (ent !== "run" && state !== "suspended") {
    if (state === "stopped" || server?.status === "off") return { state: "suspended" }
    if (box.providerServerId) return { job: { kind: "stop", target: "suspended" } }
    return { state: "suspended" }
  }

  if (state === "provisioning") {
    if (!box.providerServerId) {
      return age > PROVISION_TIMEOUT_MS ? fail(FAILED_MESSAGES.provisionTimeout) : {}
    }
    if (server === null) return fail(FAILED_MESSAGES.vanished)
    if (server?.status === "running") return { state: "booting" }
    return age > PROVISION_TIMEOUT_MS ? fail(FAILED_MESSAGES.provisionTimeout) : {}
  }

  if (server === null && box.providerServerId) return fail(FAILED_MESSAGES.vanished)

  if (TRANSIENT.includes(state)) {
    if (box.desiredState === "stopped") return { job: { kind: "stop", target: "stopped" } }
    return age > SETUP_TIMEOUT_MS ? fail(FAILED_MESSAGES.setupTimeout) : {}
  }

  if (state === "ready") {
    if (box.desiredState === "stopped") return { job: { kind: "stop", target: "stopped" } }
    if (server?.status === "off") return { state: "stopped" }
    return {}
  }

  // stopped or suspended
  if (box.desiredState === "running" && ent === "run") return { job: { kind: "start" } }
  return {}
}

const fail = (error: string): Plan => ({ state: "failed", error })

/** Applies a box callback (or the fake simulation of one) to the box state. */
export function callbackState(
  state: BoxState,
  healthy: boolean,
): { state: BoxState; becameReady: boolean } {
  if (state === "booting" || state === "converging")
    return healthy
      ? { state: "ready", becameReady: true }
      : { state: "converging", becameReady: false }
  return { state, becameReady: false }
}

type Step = BoxProgress["steps"][number]

const STEP_ORDER: BoxState[] = ["requested", "provisioning", "booting", "converging", "ready"]
const ETA_SECONDS: Partial<Record<BoxState, number>> = {
  requested: 120,
  provisioning: 100,
  booting: 70,
  converging: 40,
}

/** The provisioning timeline (frame Cloud 4) derived from the box state and events. */
export function progressSteps(
  box: Pick<BoxRow, "state" | "setupClaimed" | "readyAt" | "createdAt">,
  reached: Partial<Record<BoxState, number>>,
  lastActiveState: BoxState | null,
): { steps: Step[]; etaSeconds: number | null } {
  const failed = box.state === "failed"
  const current = (failed ? lastActiveState : (box.state as BoxState)) ?? "requested"
  const pos = STEP_ORDER.indexOf(current)
  const at = (s: BoxState) => (reached[s] ? new Date(reached[s]).toISOString() : null)
  const status = (from: number, until: number): Step["status"] => {
    if (pos < 0) return "done" // stopped, suspended and friends: the build finished earlier
    if (pos >= until) return "done"
    if (pos >= from) return failed ? "failed" : "running"
    return "pending"
  }
  const claimStatus: Step["status"] =
    box.setupClaimed || pos >= 4 || pos < 0 ? "done" : status(3, 4)
  const steps: Step[] = [
    { id: "server", label: "Creating your server", status: status(0, 2), at: at("provisioning") },
    { id: "boot", label: "Starting the system", status: status(2, 3), at: at("booting") },
    { id: "install", label: "Installing Agentbox", status: status(3, 4), at: at("converging") },
    {
      id: "claim",
      label: "Linking the box to your account",
      status: claimStatus,
      at: at("converging"),
    },
    {
      id: "ready",
      label: "Ready",
      status: pos >= 4 || pos < 0 ? "done" : "pending",
      at: at("ready"),
    },
  ]
  const eta = failed ? undefined : ETA_SECONDS[current]
  return { steps, etaSeconds: eta ?? null }
}
