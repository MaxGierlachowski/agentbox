import { cn } from "@workspace/ui/lib/utils"
import type { ReactNode } from "react"

const tones = {
  live: "border-ob-live/35 bg-ob-live-soft text-ob-live",
  brand: "border-ob-brand/40 bg-ob-brand-soft text-ob-brand-ink",
  caution: "border-ob-caution/40 bg-ob-caution-soft text-ob-caution",
  muted: "border-ob-hairline-strong bg-ob-surface-raised text-ob-ink",
} as const

/** Small status pill with a dot: "Hermes · claude-sonnet-5", "Waiting for you". */
export function SignalPill({
  tone = "muted",
  pulse = false,
  children,
  className,
}: {
  tone?: keyof typeof tones
  pulse?: boolean
  children: ReactNode
  className?: string
}) {
  return (
    <span
      data-slot="signal-pill"
      className={cn(
        "inline-flex h-6 max-w-full items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 font-medium text-xs",
        tones[tone],
        className,
      )}
    >
      <span className="relative flex size-1.5 shrink-0" aria-hidden>
        {pulse ? (
          <span className="absolute inset-0 animate-ping rounded-full bg-current opacity-60 motion-reduce:animate-none" />
        ) : null}
        <span className="relative size-1.5 rounded-full bg-current" />
      </span>
      <span className="truncate">{children}</span>
    </span>
  )
}
