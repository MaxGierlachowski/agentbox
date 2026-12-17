import { cn } from "cn"
import { ArrowRight, Loader2 } from "lucide-react"
import { Slot } from "radix-ui"
import type * as React from "react"

/** Doop ShimmerButton: a pill button with a light sweep (off under prefers-reduced-motion). */
type ShimmerButtonProps = React.ComponentProps<"button"> & {
  tone?: "brand" | "light" | "ghost"
  size?: "md" | "lg"
  arrow?: boolean
  loading?: boolean
  asChild?: boolean
}

const tones = {
  brand:
    "bg-brand-solid text-on-brand shadow-[inset_0_1px_0_rgba(255,255,255,.22),0_10px_34px_-10px_var(--brand-glow),0_0_0_1px_rgba(124,122,255,.5)]",
  light: "bg-ink text-stage",
  ghost: "border-hairline-strong bg-transparent text-ink hover:bg-surface-sunken",
}

export function ShimmerButton({
  tone = "brand",
  size = "md",
  arrow = false,
  loading = false,
  asChild = false,
  className,
  children,
  disabled,
  ...props
}: ShimmerButtonProps) {
  const Comp = asChild ? Slot.Root : "button"
  return (
    <Comp
      data-slot="shimmer-button"
      className={cn(
        "relative inline-flex shrink-0 cursor-pointer select-none items-center justify-center gap-2 overflow-hidden whitespace-nowrap rounded-full border border-transparent font-medium tracking-[-0.005em] transition-transform hover:-translate-y-px disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 motion-reduce:hover:translate-y-0",
        size === "lg" ? "h-12 px-6 text-[15px]" : "h-10 px-[18px] text-sm",
        tones[tone],
        className,
      )}
      disabled={asChild ? undefined : disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {asChild ? (
        children
      ) : (
        <>
          {tone !== "ghost" && !disabled && <span aria-hidden className="stage-shine" />}
          {loading && (
            <Loader2
              aria-hidden
              className="relative size-4 animate-spin motion-reduce:animate-none"
            />
          )}
          <span className="relative">{children}</span>
          {arrow && !loading && <ArrowRight aria-hidden className="relative size-4" />}
        </>
      )}
    </Comp>
  )
}
