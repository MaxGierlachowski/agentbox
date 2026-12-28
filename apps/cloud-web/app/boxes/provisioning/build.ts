"use client"

import type { Box, BoxProgress } from "@workspace/cloud-contract"
import { useEffect, useState } from "react"
import { almostDone, isDeleting, isPaid, isRestarting, minutes } from "@/lib/boxes"
import { t } from "@/lib/i18n"

/** When we admit that a build takes longer than usual, in seconds. */
export const SLOW_AFTER = 6 * 60

/** The box is up and can be opened. */
export const isOpen = (box: Box) => box.state === "ready" && box.openable

/** Up to which share of the bar each step reaches, by how long it usually takes. */
const PHASES = [
  { id: "server", until: 0.1 },
  { id: "boot", until: 0.3 },
  { id: "install", until: 0.95 },
  { id: "ready", until: 0.99 },
] as const
/** After this many seconds a step has filled half of its part of the bar. */
const HALF_AFTER = 45

/**
 * How much of a build is done, from 0 to 1. Within a step it slows down more and more, so it keeps
 * moving but never gets past what the box has really finished.
 */
export function buildShare({ box, steps }: Pick<BoxProgress, "box" | "steps">, now: number) {
  if (isOpen(box)) return 1
  const step = (id: string) => steps.find((s) => s.id === id)
  const open = PHASES.findIndex((p) => step(p.id)?.status !== "done")
  const index = open < 0 ? PHASES.length - 1 : open
  const { id, until } = PHASES[index] as (typeof PHASES)[number]
  const from = PHASES[index - 1]?.until ?? 0
  const startedAt = step(id)?.at
  const seconds = startedAt ? Math.max(0, (now - new Date(startedAt).getTime()) / 1000) : 0
  return from + (until - from) * (seconds / (seconds + HALF_AFTER))
}

export const tabTitle = ({ box, etaSeconds }: BoxProgress) => {
  const state =
    box.state === "ready"
      ? t("Ready")
      : box.state === "failed"
        ? t("Build stopped")
        : !isPaid(box.subscription)
          ? t("Confirming payment")
          : etaSeconds !== null
            ? almostDone(etaSeconds)
              ? t("Almost done")
              : t("{minutes} min left", { minutes: minutes(etaSeconds) })
            : t("Building")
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
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(timer)
  }, [])
  return now
}
