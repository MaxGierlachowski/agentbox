import { cn } from "@workspace/ui/lib/utils"
import { Slot } from "radix-ui"
import type * as React from "react"

/** The stage's primary action: a brand pill with a light sweep (still under reduced motion). */
export function ShimmerButton({
  className,
  asChild = false,
  size = "default",
  ...props
}: React.ComponentProps<"button"> & { asChild?: boolean; size?: "default" | "lg" }) {
  const Comp = asChild ? Slot.Root : "button"
  return (
    <Comp
      data-slot="shimmer-button"
      className={cn(
        "ob-shimmer inline-flex shrink-0 select-none items-center justify-center gap-2 whitespace-nowrap rounded-full font-medium outline-none transition-[filter,transform] hover:brightness-110 focus-visible:ring-3 focus-visible:ring-ob-brand/60 focus-visible:ring-offset-2 focus-visible:ring-offset-ob-stage active:translate-y-px disabled:pointer-events-none disabled:opacity-50 [&_svg:not([class*='size-'])]:size-4 [&_svg]:shrink-0",
        size === "lg" ? "h-12 px-6 text-[15px]" : "h-10 px-5 text-sm",
        className,
      )}
      {...props}
    />
  )
}
