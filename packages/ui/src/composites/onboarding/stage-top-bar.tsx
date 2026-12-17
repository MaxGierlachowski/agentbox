import { cn } from "@workspace/ui/lib/utils"
import { BoxIcon } from "lucide-react"
import type * as React from "react"
import type { ReactNode } from "react"

/** The stage's header: brand mark, a breadcrumb for the box, actions on the right. */
export function StageTopBar({
  crumb,
  actions,
  className,
}: {
  crumb?: ReactNode
  actions?: ReactNode
  className?: string
}) {
  return (
    <header
      className={cn(
        "sticky top-0 z-30 border-ob-hairline border-b bg-ob-stage/80 backdrop-blur supports-backdrop-filter:bg-ob-stage/60",
        className,
      )}
    >
      <div className="flex h-14 items-center gap-3 px-4 sm:h-16 sm:px-7">
        <span className="flex items-center gap-2.5">
          <span
            aria-hidden
            className="flex size-8 items-center justify-center rounded-lg bg-[linear-gradient(135deg,#8f8dff,#615fff)] text-white shadow-[0_0_18px_-4px_var(--ob-brand-glow)]"
          >
            <BoxIcon className="size-4" />
          </span>
          <span className="font-semibold text-ob-ink tracking-tight">agentbox</span>
        </span>
        {crumb ? (
          <span className="hidden min-w-0 items-center gap-3 text-ob-ink-muted text-sm sm:flex">
            <span aria-hidden className="text-ob-ink-faint">
              /
            </span>
            <span className="truncate">{crumb}</span>
          </span>
        ) : null}
        <div className="ml-auto flex min-w-0 items-center gap-1 sm:gap-2">{actions}</div>
      </div>
    </header>
  )
}

/** Quiet text button for the top bar. */
export function StageLink({
  className,
  type = "button",
  ...props
}: React.ComponentProps<"button">) {
  return (
    <button
      type={type}
      className={cn(
        "inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-ob-ink-muted text-sm outline-none transition-colors hover:text-ob-ink focus-visible:ring-3 focus-visible:ring-ob-brand/60 disabled:opacity-50 [&_svg]:size-4",
        className,
      )}
      {...props}
    />
  )
}
