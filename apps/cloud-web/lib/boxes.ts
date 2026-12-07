import { BOX_LOCATIONS, BOX_SIZES, type Box, type BoxLocation } from "@workspace/cloud-contract"
import type { Status } from "@workspace/ui/composites/status-badge"

export const COUNTRY: Record<BoxLocation, string> = {
  fsn1: "Germany",
  nbg1: "Germany",
  hel1: "Finland",
}

export const placeOf = (l: BoxLocation) => `${BOX_LOCATIONS[l]}, ${COUNTRY[l]}`

export const specOf = (size: Box["size"]) => {
  const s = BOX_SIZES[size]
  return `${s.vcpu} vCPU · ${s.memoryGb} GB · ${s.diskGb} GB`
}

/** What a new box goes through before it is ready (docs/plan/cloud.md §4). */
export const SETUP_STEPS = ["Creating the server", "Starting the server", "Installing agentbox"]
const SETUP_STEP: Partial<Record<Box["state"], number>> = {
  requested: 0,
  provisioning: 0,
  booting: 1,
  converging: 2,
}

export const setupStep = (b: Box) => SETUP_STEP[b.state]

/** The badge for a box: what it does now, including changes the worker has not finished. */
export function phaseOf(b: Box): { status: Status; label: string; settled: boolean } {
  const moving = (label: string) => ({ status: "running" as const, label, settled: false })
  if (b.desiredState === "deleted" || b.state === "destroying") return moving("Deleting")
  if (b.state === "failed") return { status: "failed", label: "Failed", settled: true }
  if (setupStep(b) !== undefined) return moving("Setting up")
  if (b.state === "ready")
    return b.desiredState === "stopped"
      ? moving("Stopping")
      : { status: "ok", label: "Ready", settled: true }
  if (b.state === "stopped")
    return b.desiredState === "running"
      ? moving("Starting")
      : { status: "pending", label: "Stopped", settled: true }
  return { status: "pending", label: b.state, settled: true }
}

export const canOpen = (b: Box) => b.state === "ready" && b.desiredState === "running"
export const canStop = canOpen
export const canStart = (b: Box) => b.state === "stopped" && b.desiredState === "stopped"
export const canDelete = (b: Box) => b.desiredState !== "deleted" && b.state !== "destroying"
