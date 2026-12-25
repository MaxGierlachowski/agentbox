"use client"

import { Spinner } from "@workspace/ui/components/spinner"
import { cn } from "@workspace/ui/lib/utils"
import { CircleAlertIcon, CircleCheckIcon, CircleIcon, KeyRoundIcon } from "lucide-react"

export type StepState = "done" | "running" | "next" | "waiting" | "failed"
export interface StepItem {
  id: string
  name: string
  note?: string
  state: StepState
}

const ICONS: Record<StepState, React.ReactNode> = {
  done: <CircleCheckIcon className="size-4 text-ob-live" aria-hidden />,
  running: <Spinner className="size-4" aria-hidden />,
  next: <CircleIcon className="size-4 opacity-40" aria-hidden />,
  waiting: <KeyRoundIcon className="size-4 text-ob-caution" aria-hidden />,
  failed: <CircleAlertIcon className="size-4 text-destructive" aria-hidden />,
}

/** What a run does, one plain line each: name, what it is for and how far it is. No log. */
export function StepList({
  items,
  words,
  label,
  className,
}: {
  items: StepItem[]
  words: Record<StepState, string>
  label: string
  className?: string
}) {
  return (
    <ul
      aria-label={label}
      data-testid="step-list"
      className={cn("max-h-80 divide-y overflow-y-auto rounded-xl border text-sm", className)}
    >
      {items.map((i) => (
        <li key={i.id} className="flex items-center gap-3 px-4 py-2.5" data-state={i.state}>
          <span className="shrink-0">{ICONS[i.state]}</span>
          <div className="min-w-0 flex-1">
            <p className="break-words font-medium text-foreground">{i.name}</p>
            {i.note ? <p className="text-muted-foreground text-xs">{i.note}</p> : null}
          </div>
          <span className="shrink-0 text-muted-foreground text-xs">{words[i.state]}</span>
        </li>
      ))}
    </ul>
  )
}
