import { cn } from "@workspace/ui/lib/utils"
import type * as React from "react"

/** A quick answer the owner can send with one click. */
export function SuggestionChip({
  className,
  type = "button",
  ...props
}: React.ComponentProps<"button">) {
  return (
    <button
      type={type}
      data-slot="suggestion-chip"
      className={cn(
        "inline-flex h-9 items-center rounded-full border border-ob-hairline-strong bg-ob-surface-raised px-3.5 text-ob-ink text-sm outline-none transition-colors hover:border-ob-brand/50 hover:bg-ob-brand-soft focus-visible:ring-3 focus-visible:ring-ob-brand/60 disabled:pointer-events-none disabled:opacity-50",
        className,
      )}
      {...props}
    />
  )
}
