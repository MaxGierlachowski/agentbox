"use client"

import type { Box, BoxProgress } from "@workspace/cloud-contract"
import { useEffect, useState } from "react"
import { isDeleting, isPaid, isRestarting, minutes } from "@/lib/boxes"

/** When we admit that a build takes longer than usual, in seconds. */
export const SLOW_AFTER = 6 * 60

/** The box is up and can be opened. */
export const isOpen = (box: Box) => box.state === "ready" && box.openable

/** How much of a build is done, from 0 to 1. It only moves when the box finishes a step. */
export function buildShare({ box, steps }: Pick<BoxProgress, "box" | "steps">) {
  if (isOpen(box)) return 1
  const done = steps.filter((s) => s.status === "done").length
  return Math.min(0.95, (done + 0.5) / steps.length)
}

export const tabTitle = ({ box, etaSeconds }: BoxProgress) => {
  const state =
    box.state === "ready"
      ? "Ready"
      : box.state === "failed"
        ? "Build stopped"
        : !isPaid(box.subscription)
          ? "Confirming payment"
          : etaSeconds !== null
            ? `${minutes(etaSeconds)} min left`
            : "Building"
  return `${state} · ${box.name}`
}

/** Where a box belongs that has no build to show, or null. */
export function betterPage(box: Box) {
  if (
    isDeleting(box) ||
    isRestarting(box) ||
    box.desiredState === "stopped" ||
    ["stopped", "suspended"].includes(box.state)
  )
    return "/boxes"
  if (box.state === "requested" && ["canceled", "unpaid"].includes(box.subscription.status))
    return `/new?box=${encodeURIComponent(box.id)}`
  return null
}

/** A clock that ticks every second for the elapsed timer. */
export function useNow() {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(t)
  }, [])
  return now
}
