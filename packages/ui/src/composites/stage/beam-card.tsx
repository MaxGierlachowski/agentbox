import { cn } from "cn"
import type * as React from "react"

/** Doop BeamCard: a raised card; `beam` adds the rotating border light (Magic UI border-beam). */
export function BeamCard({
  beam = false,
  className,
  ...props
}: React.ComponentProps<"div"> & { beam?: boolean }) {
  return (
    <div
      data-slot="beam-card"
      className={cn(
        "relative w-full rounded-3xl border border-hairline bg-surface-raised p-6 text-ink",
        beam && "stage-beam shadow-[0_30px_80px_-30px_rgba(124,122,255,.35)]",
        className,
      )}
      {...props}
    />
  )
}
