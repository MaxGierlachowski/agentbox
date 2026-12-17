import { cn } from "@workspace/ui/lib/utils"

/** Hermes' face in the setup: a lit sphere that breathes while Hermes thinks. */
export function HermesOrb({
  size = 28,
  thinking = false,
  className,
}: {
  size?: number
  thinking?: boolean
  className?: string
}) {
  return (
    <span
      aria-hidden
      data-slot="hermes-orb"
      data-state={thinking ? "thinking" : "idle"}
      className={cn("ob-orb inline-block shrink-0 rounded-full", className)}
      style={{ width: size, height: size }}
    />
  )
}
