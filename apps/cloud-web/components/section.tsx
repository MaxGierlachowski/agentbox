import { cn } from "@workspace/ui/lib/utils"
import type { ReactNode } from "react"
import { useJourney } from "@/lib/use-config"

/** A titled panel section (billing and account pages). */
export function Section({
  title,
  description,
  action,
  children,
  className,
}: {
  title: string
  description?: ReactNode
  action?: ReactNode
  children?: ReactNode
  className?: string
}) {
  const journey = useJourney()
  const id = `section-${title.toLowerCase().replace(/\W+/g, "-")}`
  return (
    <section
      aria-labelledby={id}
      className={cn("rounded-3xl border border-hairline bg-surface-raised p-6 sm:p-7", className)}
    >
      <div
        className={cn(
          "flex flex-wrap items-start justify-between gap-4",
          journey && "sm:items-center",
        )}
      >
        <div className="min-w-0">
          <h2 id={id} className="font-[650] text-lg tracking-[-0.02em]">
            {title}
          </h2>
          {description && <p className="mt-1 max-w-xl text-ink-muted text-sm">{description}</p>}
        </div>
        {action}
      </div>
      {children && <div className={cn("mt-5", journey && "empty:hidden")}>{children}</div>}
    </section>
  )
}
