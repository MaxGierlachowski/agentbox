import { cn } from "@workspace/ui/lib/utils"
import type { ReactNode } from "react"
import { HermesOrb } from "./hermes-orb"

/** Hermes in the middle, the installed tools circling it on two rings. */
export function OrbitHero({ items, className }: { items: ReactNode[]; className?: string }) {
  const inner = items.filter((_, i) => i % 2 === 0).slice(0, 4)
  const outer = items.filter((_, i) => i % 2 === 1).slice(0, 5)
  return (
    <div aria-hidden className={cn("relative mx-auto size-[300px] sm:size-[400px]", className)}>
      <div className="absolute inset-0 rounded-full bg-[radial-gradient(circle,var(--ob-brand-glow),transparent_60%)] opacity-70" />
      <Ring items={outer} className="inset-0" offset={20} />
      <Ring items={inner} className="inset-[19%]" offset={-35} />
      <div className="absolute inset-0 flex items-center justify-center">
        <HermesOrb size={88} thinking />
      </div>
    </div>
  )
}

function Ring({
  items,
  className,
  offset,
}: {
  items: ReactNode[]
  className: string
  offset: number
}) {
  return (
    <div
      className={cn(
        "ob-orbit absolute rounded-full border border-ob-hairline-strong border-dashed",
        className,
      )}
    >
      {items.map((item, i) => {
        const angle = ((360 / Math.max(items.length, 1)) * i + offset) * (Math.PI / 180)
        return (
          <span
            key={i}
            className="absolute"
            style={{
              left: `${50 + 50 * Math.cos(angle)}%`,
              top: `${50 + 50 * Math.sin(angle)}%`,
              transform: "translate(-50%, -50%)",
            }}
          >
            <span className="ob-orbit-counter flex size-10 items-center justify-center rounded-xl border border-ob-hairline-strong bg-ob-surface-raised font-semibold text-ob-ink text-xs shadow-[0_8px_24px_-8px_rgb(0_0_0/0.8)]">
              {item}
            </span>
          </span>
        )
      })}
    </div>
  )
}
