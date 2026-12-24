import { cn } from "@workspace/ui/lib/utils"
import { CheckIcon } from "lucide-react"
import type { ReactNode } from "react"

export type SetupRailState = "done" | "current" | "todo"

/** One stage of the setup in the left rail: a ring, a check once done, a hint underneath. */
export function SetupRailItem({
  title,
  hint,
  state,
}: {
  title: string
  hint: ReactNode
  state: SetupRailState
}) {
  return (
    <li
      aria-current={state === "current" ? "step" : undefined}
      className={cn(
        "flex gap-3 rounded-xl px-2.5 py-2.5",
        state === "current" && "bg-ob-brand-soft ring-1 ring-ob-brand/25",
      )}
    >
      <span
        className={cn(
          "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full",
          state === "done" && "bg-ob-live text-ob-stage",
          state === "current" && "border-[1.5px] border-ob-brand",
          state === "todo" && "border border-ob-hairline-strong",
        )}
      >
        {state === "done" ? <CheckIcon className="size-3" strokeWidth={3} aria-hidden /> : null}
        {state === "current" ? (
          <span className="size-2 rounded-full bg-ob-brand" aria-hidden />
        ) : null}
      </span>
      <span className="grid min-w-0">
        <span className="font-medium text-ob-ink text-sm">
          {title}
          <span className="sr-only">
            {state === "done" ? " (done)" : state === "current" ? " (current)" : ""}
          </span>
        </span>
        <span
          className={cn(
            "truncate text-xs",
            state === "current" ? "text-ob-ink/80" : "text-ob-ink-muted",
          )}
        >
          {hint}
        </span>
      </span>
    </li>
  )
}

export function SetupRail({
  heading,
  children,
  className,
}: {
  heading: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <nav aria-label="Setup progress" className={cn("space-y-3", className)}>
      <p className="px-2.5 font-medium text-[11px] text-ob-ink-muted uppercase tracking-[0.12em]">
        {heading}
      </p>
      <ol className="space-y-1">{children}</ol>
    </nav>
  )
}
