import { cn } from "@workspace/ui/lib/utils"
import { CheckIcon, LoaderCircleIcon } from "lucide-react"
import type { ReactNode } from "react"

/** One command Hermes ran, in mono: a check when done, a spinner while running. */
export function ToolCallRow({
  label,
  running = false,
  duration,
  className,
}: {
  label: string
  running?: boolean
  duration?: ReactNode
  className?: string
}) {
  return (
    <div
      data-slot="tool-call-row"
      className={cn(
        "flex min-w-0 items-center gap-3 rounded-[10px] border border-ob-hairline bg-ob-surface-sunken px-3 py-1.5",
        className,
      )}
    >
      <span
        className={cn(
          "flex size-5 shrink-0 items-center justify-center rounded-full",
          running ? "text-ob-brand-ink" : "bg-ob-live-soft text-ob-live",
        )}
      >
        {running ? (
          <LoaderCircleIcon
            className="size-3.5 animate-spin motion-reduce:animate-none"
            aria-label="Running"
          />
        ) : (
          <CheckIcon className="size-3" aria-label="Done" />
        )}
      </span>
      <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-ob-ink-muted">
        {label}
      </span>
      {duration ? (
        <span className="shrink-0 text-ob-ink-muted text-xs tabular-nums">{duration}</span>
      ) : null}
    </div>
  )
}
