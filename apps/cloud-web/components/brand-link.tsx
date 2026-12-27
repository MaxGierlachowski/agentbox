"use client"

import { StageTopBar } from "@workspace/ui/composites/stage/stage-top-bar"
import Link from "next/link"
import type { ComponentProps } from "react"
import { t } from "@/lib/i18n"

/** StageTopBar whose brand links home. */
export function TopBar(props: Omit<ComponentProps<typeof StageTopBar>, "home">) {
  return (
    <StageTopBar
      {...props}
      home={(brand) => (
        <Link
          href="/"
          aria-label={t("agentbox home")}
          className="flex items-center gap-2.5 rounded-md"
        >
          {brand}
        </Link>
      )}
    />
  )
}
