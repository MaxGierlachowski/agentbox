import { cn } from "cn"
import type * as React from "react"

export type SignalTone = "live" | "brand" | "caution" | "muted" | "danger"

const tones: Record<SignalTone, string> = {
  live: "text-live bg-live-soft border-[rgba(52,211,153,.2)]",
  brand: "text-brand-ink bg-brand-soft border-[rgba(124,122,255,.25)]",
  caution: "text-caution bg-caution-soft border-[rgba(245,158,11,.25)]",
  muted: "text-ink-muted bg-transparent border-hairline-strong",
  danger: "text-danger bg-danger-soft border-[rgba(248,113,113,.25)]",
}

/** Doop SignalPill: a small status pill with a dot. */
export function SignalPill({
  tone = "live",
  className,
  children,
  ...props
}: React.ComponentProps<"span"> & { tone?: SignalTone }) {
  return (
    <span
      data-slot="signal-pill"
      data-tone={tone}
      className={cn(
        "inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 font-medium text-xs",
        tones[tone],
        className,
      )}
      {...props}
    >
      <span aria-hidden className="size-1.5 rounded-full bg-current" />
      {children}
    </span>
  )
}
