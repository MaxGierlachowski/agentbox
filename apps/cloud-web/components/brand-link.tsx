import { StageTopBar } from "@workspace/ui/composites/stage/stage-top-bar"
import Link from "next/link"
import type { ComponentProps } from "react"

/** StageTopBar whose brand links home. */
export function TopBar(props: Omit<ComponentProps<typeof StageTopBar>, "home">) {
  return (
    <StageTopBar
      {...props}
      home={(brand) => (
        <Link href="/" aria-label="agentbox home" className="flex items-center gap-2.5 rounded-md">
          {brand}
        </Link>
      )}
    />
  )
}
