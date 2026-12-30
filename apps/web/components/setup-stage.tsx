"use client"

import { SignalPill } from "@workspace/ui/composites/onboarding/signal-pill"
import type { ReactNode } from "react"
import { Stage } from "@/components/stage"
import { t } from "@/lib/i18n"
import { CertExplainer } from "./cert-explainer"

export const SETUP_LABEL = "block font-medium text-ob-ink text-sm"
export const SETUP_INPUT =
  "h-11 rounded-xl border-ob-hairline-strong bg-ob-surface-sunken px-3.5 text-[15px] text-ob-ink placeholder:text-ob-ink-muted dark:bg-ob-surface-sunken"

/** The first steps on a new box: a card on the dark stage, the certificate note under it. */
export function SetupStage({ children }: { children: ReactNode }) {
  return (
    <Stage
      crumb={t("Setup")}
      actions={<SignalPill tone="live">{t("Box online")}</SignalPill>}
      className="items-center justify-center px-4 py-10 sm:py-16"
    >
      <main className="w-full max-w-[440px] space-y-4">
        {children}
        <CertExplainer />
      </main>
    </Stage>
  )
}
