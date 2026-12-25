"use client"

import { useQuery } from "@tanstack/react-query"
import type { GuideState, OnboardingState } from "@workspace/contract"
import { SetupRail, SetupRailItem } from "@workspace/ui/composites/onboarding/setup-rail"
import { SignalPill } from "@workspace/ui/composites/onboarding/signal-pill"
import { StageTopBar } from "@workspace/ui/composites/onboarding/stage-top-bar"
import { cn } from "@workspace/ui/lib/utils"
import { type ReactNode, useEffect } from "react"
import { firstRun } from "@/lib/onboarding"
import { orpc } from "@/lib/orpc"

/**
 * The dark stage of the guided setup (claim, Connect AI, the chat with Ace, first task). While it
 * is shown the whole document is dark, so dialogs, menus and toasts in portals match it.
 */
export function Stage({
  crumb,
  actions,
  children,
  className,
}: {
  crumb?: ReactNode
  actions?: ReactNode
  children: ReactNode
  className?: string
}) {
  useEffect(() => {
    const root = document.documentElement
    const had = root.classList.contains("dark")
    root.classList.add("dark")
    return () => {
      if (!had) root.classList.remove("dark")
    }
  }, [])
  return (
    <div className="dark">
      <div className="ob-stage ob-backdrop flex min-h-svh flex-col overflow-x-clip font-sans">
        <StageTopBar crumb={crumb} actions={actions} />
        <div className={cn("flex flex-1 flex-col", className)}>{children}</div>
      </div>
    </div>
  )
}

/** "box-7f3a · Setup": the box's hostname once signed in. */
export function useBoxCrumb(label: string) {
  const info = useQuery({ ...orpc.system.info.queryOptions(), staleTime: Number.POSITIVE_INFINITY })
  return info.data ? `${info.data.hostname} · ${label}` : label
}

type FirstRun = Pick<OnboardingState, "completed" | "skipped" | "about" | "template">

/** The three screens of the first run, left of the content. */
export function StageRail({ state, now }: { state: FirstRun; now: string }) {
  const ai = useQuery(orpc.ai.status.queryOptions())
  const model = ai.data?.hermes.ready ? ai.data.hermes.model : null
  const hints = {
    ai: model ?? "One key or sign in",
    role: state.about || state.template || "One sentence is enough",
    apply: "Ace starts working",
  }
  return (
    <SetupRail heading="Your setup" className="sticky top-24">
      {firstRun(state, now).map((s) => (
        <SetupRailItem key={s.id} title={s.title} hint={hints[s.id]} state={s.state} />
      ))}
    </SetupRail>
  )
}

/** The rail as one line. */
export function StageProgress({
  state,
  now,
  className,
}: {
  state: FirstRun
  now: string
  className?: string
}) {
  const steps = firstRun(state, now)
  const at = steps.findIndex((s) => s.state === "current")
  return (
    <p
      className={cn(
        "font-medium text-[11px] text-ob-ink-muted uppercase tracking-[0.12em]",
        className,
      )}
    >
      Step {at + 1} of {steps.length} · {steps[at]?.title}
    </p>
  )
}

/** Ace's state, top right: waiting for a model, thinking, needs you, or ready on a model. */
export function AcePill({ chat }: { chat: boolean }) {
  const ai = useQuery(orpc.ai.status.queryOptions())
  const guide: GuideState | undefined = useQuery({
    ...orpc.guide.get.queryOptions(),
    enabled: chat,
  }).data
  const hermes = ai.data?.hermes
  if (!hermes) return null
  if (!hermes.ready) return <SignalPill tone="muted">Ace is waiting for a model</SignalPill>
  if (guide?.items.some((i) => i.kind === "approval" && !i.answer))
    return (
      <SignalPill tone="caution" pulse>
        Ace needs you
      </SignalPill>
    )
  if (guide?.busy)
    return (
      <SignalPill tone="brand" pulse>
        {guide.restarting ? "Ace is restarting" : "Ace is thinking"}
      </SignalPill>
    )
  return (
    <SignalPill tone="live" className="max-w-[46vw]">
      Ace · {hermes.model}
    </SignalPill>
  )
}

/** "9 of 9 services running" on the first task screen. */
export function ServicesPill() {
  const services = useQuery({ ...orpc.system.services.queryOptions(), refetchInterval: 15_000 })
  const list = services.data
  if (!list?.length) return null
  const up = list.filter((s) => s.active && s.healthy).length
  return (
    <SignalPill tone={up === list.length ? "live" : "caution"}>
      {up} of {list.length} services running
    </SignalPill>
  )
}
