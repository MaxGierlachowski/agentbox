"use client"

import { useQuery } from "@tanstack/react-query"
import type { GuideState, OnboardingState, OnboardingStep } from "@workspace/contract"
import { SetupRail, SetupRailItem } from "@workspace/ui/composites/onboarding/setup-rail"
import { SignalPill } from "@workspace/ui/composites/onboarding/signal-pill"
import { StageTopBar } from "@workspace/ui/composites/onboarding/stage-top-bar"
import { cn } from "@workspace/ui/lib/utils"
import { type ReactNode, useEffect } from "react"
import { orpc } from "@/lib/orpc"

/**
 * The dark stage of the guided setup (claim, Connect AI, the Hermes chat, hand-off). While it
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

// ---------------------------------------------------------------------------------------------
// Setup rail: the nine steps folded into the five stages the owner sees in the guided setup.

interface Group {
  title: string
  hint: string
  steps: OnboardingStep[]
  doneHint: (s: OnboardingState) => string
}

const GROUPS: Group[] = [
  {
    title: "Connect AI",
    hint: "Gives Hermes a brain",
    steps: ["ai"],
    doneHint: () => "Hermes has a model",
  },
  {
    title: "About you",
    hint: "One sentence is enough",
    steps: ["role"],
    doneHint: (s) => s.about || s.roles.join(", ") || "Done",
  },
  {
    title: "Your toolkit",
    hint: "Hermes proposes, you approve",
    steps: ["toolkit"],
    doneHint: (s) => `${count(s)} items picked`,
  },
  {
    title: "Accounts and repos",
    hint: "GitHub, SSH, browser logins",
    steps: ["accounts"],
    doneHint: () => "Signed in",
  },
  {
    title: "Install and hand off",
    hint: "First task in Agentbox UI",
    steps: ["apply"],
    doneHint: () => "Ready",
  },
]

const count = (s: OnboardingState) =>
  s.selection.skills.length + s.selection.mcps.length + s.selection.clis.length

const LEFT = ["", "about 1 min left", "about 2 min left", "about 4 min left", "about 5 min left"]

function groupStates(state: OnboardingState) {
  const settled = new Set([...state.completed, ...state.skipped])
  const done = GROUPS.map((g) => g.steps.every((s) => settled.has(s)))
  const current = done.indexOf(false)
  return { done, current }
}

export function StageRail({ state, note }: { state: OnboardingState; note?: ReactNode }) {
  const ai = useQuery(orpc.ai.status.queryOptions())
  const h = ai.data?.hermes
  const hermesModel = h?.ready
    ? `${h.source === "claude-account" ? "Claude subscription" : (h.provider ?? "API key")} · ${h.model}`
    : null
  const { done, current } = groupStates(state)
  const remaining = done.filter((d) => !d).length
  const heading =
    remaining === GROUPS.length
      ? "Your setup · about 6 min"
      : `Your setup · ${LEFT[remaining] ?? "almost done"}`
  return (
    <aside className="hidden h-full lg:block">
      <div className="sticky top-24 space-y-6">
        <SetupRail heading={remaining ? heading : "Your setup · done"}>
          {GROUPS.map((g, i) => {
            const hint =
              done[i] && i === 0 && hermesModel
                ? hermesModel
                : done[i]
                  ? g.doneHint(state)
                  : i === 2 && i === current && count(state)
                    ? `${count(state)} items proposed`
                    : g.hint
            return (
              <SetupRailItem
                key={g.title}
                title={g.title}
                hint={hint}
                state={done[i] ? "done" : i === current ? "current" : "todo"}
              />
            )
          })}
        </SetupRail>
        {note ? (
          <p className="rounded-xl border border-ob-hairline-strong border-dashed p-3.5 text-[13px] text-ob-ink-muted leading-relaxed">
            {note}
          </p>
        ) : null}
      </div>
    </aside>
  )
}

/** Mobile: the rail as one line above the chat. */
export function StageProgress({ state }: { state: OnboardingState }) {
  const { done, current } = groupStates(state)
  const at = current === -1 ? GROUPS.length - 1 : current
  return (
    <p className="font-medium text-[11px] text-ob-ink-muted uppercase tracking-[0.12em] lg:hidden">
      Step {at + 1} of {GROUPS.length} · {GROUPS[at]?.title}
      <span className="sr-only"> ({done.filter(Boolean).length} done)</span>
    </p>
  )
}

/** Hermes' state, top right: waiting for a model, thinking, needs you, or ready on a model. */
export function HermesPill({ chat }: { chat: boolean }) {
  const ai = useQuery(orpc.ai.status.queryOptions())
  const guide: GuideState | undefined = useQuery({
    ...orpc.guide.get.queryOptions(),
    enabled: chat,
  }).data
  const hermes = ai.data?.hermes
  if (!hermes) return null
  if (!hermes.ready) return <SignalPill tone="muted">Hermes is waiting for a model</SignalPill>
  if (guide?.items.some((i) => i.kind === "approval" && !i.answer))
    return (
      <SignalPill tone="caution" pulse>
        Hermes needs you
      </SignalPill>
    )
  if (guide?.busy)
    return (
      <SignalPill tone="brand" pulse>
        Hermes is thinking
      </SignalPill>
    )
  return (
    <SignalPill tone="live" className="max-w-[46vw]">
      Hermes · {hermes.model}
    </SignalPill>
  )
}

/** "9 of 9 services running" on the hand-off. */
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
