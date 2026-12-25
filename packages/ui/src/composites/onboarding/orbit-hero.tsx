import { cn } from "@workspace/ui/lib/utils"
import { HermesOrb } from "./hermes-orb"

const RING = "ob-orbit absolute rounded-full border border-ob-hairline-strong border-dashed"

/** Ace in the middle of two slowly turning rings. */
export function OrbitHero({ className }: { className?: string }) {
  return (
    <div aria-hidden className={cn("relative mx-auto size-[300px] sm:size-[400px]", className)}>
      <div className="absolute inset-0 rounded-full bg-[radial-gradient(circle,var(--ob-brand-glow),transparent_60%)] opacity-70" />
      <div className={cn(RING, "inset-0")} />
      <div className={cn(RING, "inset-[19%]")} />
      <div className="absolute inset-0 flex items-center justify-center">
        <HermesOrb size={88} thinking />
      </div>
    </div>
  )
}
