import { cn } from "@workspace/ui/lib/utils"
import type * as React from "react"

/** Raised card on the stage; `beam` adds a light travelling around its border. */
export function BeamCard({
  beam = true,
  className,
  ...props
}: React.ComponentProps<"div"> & { beam?: boolean }) {
  return (
    <div
      data-slot="beam-card"
      className={cn(
        "ob-glow relative rounded-[22px] bg-ob-surface-raised p-5 sm:p-6",
        beam && "ob-beam",
        className,
      )}
      {...props}
    />
  )
}
