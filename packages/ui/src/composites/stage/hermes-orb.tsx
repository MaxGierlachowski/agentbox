import { cn } from "cn"

/** Doop HermesOrb: Hermes' avatar, a brand orb that breathes while Hermes is thinking. */
export function HermesOrb({
  size = "sm",
  state = "idle",
  className,
}: {
  size?: "sm" | "lg"
  state?: "idle" | "thinking"
  className?: string
}) {
  return (
    <span
      aria-hidden
      data-state={state}
      className={cn(
        "stage-orb relative inline-flex shrink-0 rounded-full",
        size === "lg" ? "size-[88px]" : "size-7",
        className,
      )}
    />
  )
}
