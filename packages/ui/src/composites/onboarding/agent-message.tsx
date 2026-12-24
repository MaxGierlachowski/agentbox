import { cn } from "@workspace/ui/lib/utils"
import type { ReactNode } from "react"
import { HermesOrb } from "./hermes-orb"

/** A message from the assistant: orb, name and meta line, then the body indented under the name. */
export function AgentMessage({
  name = "Ace",
  meta,
  thinking = false,
  children,
  className,
}: {
  name?: string
  meta?: ReactNode
  thinking?: boolean
  children: ReactNode
  className?: string
}) {
  return (
    <div
      data-slot="agent-message"
      className={cn("ob-rise grid grid-cols-[28px_1fr] gap-x-3 sm:gap-x-4", className)}
    >
      <HermesOrb thinking={thinking} className="mt-0.5" />
      <div className="min-w-0">
        <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
          <span className="font-semibold text-ob-ink">{name}</span>
          {meta ? <span className="text-ob-ink-muted text-xs">{meta}</span> : null}
        </p>
        <div className="mt-2 space-y-4 text-[15px] text-ob-ink leading-relaxed">{children}</div>
      </div>
    </div>
  )
}

/** The owner's message: a quiet bubble on the right. */
export function UserMessage({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      data-slot="user-message"
      className={cn(
        "ob-rise ml-auto w-fit max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md border border-ob-hairline-strong bg-ob-surface-raised px-4 py-2.5 text-[15px] text-ob-ink",
        className,
      )}
    >
      {children}
    </div>
  )
}
