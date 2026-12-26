"use client"

import { StageTopBar } from "@workspace/ui/composites/onboarding/stage-top-bar"
import { cn } from "@workspace/ui/lib/utils"
import { type ReactNode, useEffect } from "react"

/**
 * The dark stage of the claim. While it is shown the whole document is dark, so toasts in portals
 * match it.
 */
export function Stage({
  crumb,
  actions,
  children,
  className,
}: {
  crumb?: ReactNode
  actions?: ReactNode
  children: ReactNode
  className?: string
}) {
  useEffect(() => {
    const root = document.documentElement
    const had = root.classList.contains("dark")
    root.classList.add("dark")
    return () => {
      if (!had) root.classList.remove("dark")
    }
  }, [])
  return (
    <div className="dark">
      <div className="ob-stage ob-backdrop flex min-h-svh flex-col overflow-x-clip font-sans">
        <StageTopBar crumb={crumb} actions={actions} />
        <div className={cn("flex flex-1 flex-col", className)}>{children}</div>
      </div>
    </div>
  )
}
