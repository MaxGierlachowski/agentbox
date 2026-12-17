import { cn } from "cn"
import type * as React from "react"

/** The agentbox mark: a cube on a brand gradient tile. */
export function AgentboxMark({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex size-[30px] items-center justify-center rounded-[9px] bg-[linear-gradient(140deg,#8f8dff,#4f39f6)] text-white shadow-[inset_0_1px_0_rgba(255,255,255,.3),0_6px_20px_-6px_var(--brand-glow)]",
        className,
      )}
    >
      <svg
        aria-hidden="true"
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" />
        <path d="m3.3 7 8.7 5 8.7-5" />
        <path d="M12 22V12" />
      </svg>
    </span>
  )
}

/**
 * Doop StageTopBar: mark, wordmark, a breadcrumb and an actions slot on the right.
 * `home` renders the brand as a link (pass an anchor or a framework Link).
 */
export function StageTopBar({
  crumb,
  home,
  actions,
  className,
}: {
  crumb?: React.ReactNode
  home?: (brand: React.ReactNode) => React.ReactNode
  actions?: React.ReactNode
  className?: string
}) {
  const brand = (
    <>
      <AgentboxMark />
      <span className="font-[650] text-[15px] tracking-[-0.02em]">agentbox</span>
    </>
  )
  return (
    <header
      className={cn(
        "flex h-16 w-full items-center justify-between gap-4 px-4 text-ink sm:px-7",
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        {home ? home(brand) : <span className="flex items-center gap-2.5">{brand}</span>}
        {crumb && (
          <>
            <span aria-hidden className="text-ink-faint">
              /
            </span>
            <span className="truncate text-ink-muted text-sm">{crumb}</span>
          </>
        )}
      </div>
      {actions && (
        <div className="flex shrink-0 items-center gap-3 text-[13.5px] text-ink-muted">
          {actions}
        </div>
      )}
    </header>
  )
}
