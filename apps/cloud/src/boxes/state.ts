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
/** Boxes report every 4 to 5 minutes: after three missed reports something is wrong. */
export const SILENT_AFTER_MS = 16 * MINUTE

/**
 * What the subscription allows for a box (cloud.md §4): `run` for trialing and active (and
 * past_due during the grace period), `suspend` once billing stopped, `none` before checkout.
 */
export type Entitlement = "run" | "suspend" | "none"

export function entitlement(
  sub: Pick<SubscriptionRow, "status" | "statusChangedAt"> | null | undefined,
  now: number,
): Entitlement {
  if (!sub) return "none"
  switch (sub.status as SubscriptionStatus) {
    case "trialing":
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
  box: Pick<
    BoxRow,
    "state" | "desiredState" | "providerServerId" | "stateChangedAt" | "readyAt" | "error"
  >
  entitlement: Entitlement
  /** Observed provider server, undefined when not looked up, null when it does not exist. */
  server: { status: ServerStatus } | null | undefined
  now: number
}

export const RESTARTING = "Your box is restarting. This takes a few minutes."

/** The box should run, but does not report any more. */
export const isSilent = (
  box: Pick<BoxRow, "state" | "desiredState" | "lastSeenAt" | "error">,
  now: number,
) =>
  box.state === "ready" &&
  box.desiredState === "running" &&
  box.error === null &&
  now - (box.lastSeenAt ?? now) > SILENT_AFTER_MS

/** The build stopped: the box is failed until the user retries. */
export const FAILED_MESSAGES = {
  create:
    "We could not create your server. Build it again, or contact support if it keeps failing.",
  vanished: "The server of this box disappeared. Build it again.",
  provisionTimeout: "Creating the server took too long. Build it again.",
  setupTimeout: "The box did not finish setting up in time. Build it again.",
} as const

/** Something is slow or failing, but the box keeps its state and we keep trying. */
export const TRYING_MESSAGES = {
  create: "Creating your server takes longer than usual. We keep trying.",
  full: "We have no free servers right now. We build your box as soon as one is free.",
  start: "Starting your box takes longer than usual. We keep trying.",
  stop: "Stopping your box takes longer than usual. We keep trying.",
  destroy: "Removing the old server takes longer than usual. We keep trying.",
  noAnswer:
    "Your box started but does not answer yet. Your data is safe. Stop and start it, or contact support.",
} as const

/** Longer than a server takes to switch itself on after an image was written to it. */
const OFF_FOR_MS = 3 * 60_000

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
  if (state === "failed")
    return ent === "suspend" && box.providerServerId
      ? { job: { kind: "stop", target: "suspended" } }
      : {}
  if (state === "deleted" || state === "destroying") return {}

  if (state === "requested") {
    if (box.providerServerId) return { job: { kind: "destroy" } }
    return ent === "run" ? { state: "provisioning", job: { kind: "create" } } : {}
  }

  if (!HAS_SERVER.includes(state)) return {}

  // Billing stopped: power off and keep the disk.
  if (ent !== "run" && state !== "suspended") {
    if (state === "stopped" || server?.status === "off") return { state: "suspended" }
    if (box.providerServerId) return { job: { kind: "stop", target: "suspended" } }
    return { state: "requested" } // nothing was built yet
  }

  if (state === "provisioning") {
    if (!box.providerServerId) return { job: { kind: "create" } }
    if (server === null) return fail(FAILED_MESSAGES.vanished)
    if (server?.status === "running") return { state: "booting" }
    return age > PROVISION_TIMEOUT_MS ? fail(FAILED_MESSAGES.provisionTimeout) : {}
  }

  if (server === null && box.providerServerId) return fail(FAILED_MESSAGES.vanished)

  if (TRANSIENT.includes(state)) {
    if (box.desiredState === "stopped") return { job: { kind: "stop", target: "stopped" } }
    // Off although it should run, for example after a restore: switch it on.
    if (server?.status === "off" && age > OFF_FOR_MS) return { job: { kind: "start" } }
    if (age <= SETUP_TIMEOUT_MS) return {}
    if (!box.readyAt) return fail(FAILED_MESSAGES.setupTimeout)
    // It worked before, so its disk holds data: never offer a rebuild, only say what is going on.
    return box.error ? {} : { error: TRYING_MESSAGES.noAnswer }
  }

  if (state === "ready") {
    if (box.desiredState === "stopped") return { job: { kind: "stop", target: "stopped" } }
    if (server?.status === "off") return { state: "stopped" }
    return {}
  }

  // stopped or suspended
  if (ent !== "run") return {}
  if (box.desiredState === "running") return { job: { kind: "start" } }
  return state === "suspended" ? { state: "stopped" } : {}
}

const fail = (error: string): Plan => ({ state: "failed", error })

/** The box state after a callback. `usable`: its services run and the customer can open it. */
export function callbackState(state: BoxState, usable: boolean): BoxState {
  if (state === "booting" || state === "converging") return usable ? "ready" : "converging"
  // It came up after we gave up on it.
  if (state === "failed" && usable) return "ready"
  return state
}

type Step = BoxProgress["steps"][number]

const STEP_ORDER: BoxState[] = ["requested", "provisioning", "booting", "converging", "ready"]
/** A whole build from a prepared image (`HCLOUD_IMAGE`, `PROXMOX_IMAGE`), from the order to ready. Without one: 9 minutes. */
export const BUILD_SECONDS = 2 * 60

/** What a box installs, in the customer's words: they never meet the parts behind Ace. */
export function installLabel(step: string) {
  if (/hermes|^ace\b/i.test(step)) return "Ace, your assistant"
  if (/paseo|^coding agents|^claude code/i.test(step)) return "your coding agents"
  if (/kasmvnc|chrome|^browser/i.test(step)) return "your browser"
  if (/caddy|iroh|firewall/i.test(step)) return "your secure connection"
  return "the basics"
}

/** The provisioning timeline (frame Cloud 4) derived from the box state and events. */
export function progressSteps(
  box: Pick<BoxRow, "state" | "setupClaimed" | "error">,
  reached: Partial<Record<BoxState, number>>,
  lastActiveState: BoxState | null,
  now: number,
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
  const claimStatus: Step["status"] = box.setupClaimed || pos >= 4 || pos < 0 ? "done" : "pending"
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
  // With an error we are trying again, and nobody knows how long that takes.
  const building = !failed && !box.error && pos >= 0 && pos < 4
  const elapsed = Math.floor((now - (reached.provisioning ?? now)) / 1000)
  const left = BUILD_SECONDS - elapsed
  return { steps, etaSeconds: building && left > 0 ? left : null }
}
