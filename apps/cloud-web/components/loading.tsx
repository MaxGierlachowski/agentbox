"use client"

import { ShimmerButton } from "@workspace/ui/composites/stage/shimmer-button"
import { cn } from "@workspace/ui/lib/utils"
import Link from "next/link"
import { t } from "@/lib/i18n"
import { useJourney } from "@/lib/use-config"
import { AceWaiting } from "./ace-waiting"
import { Notice } from "./field"

export function PageLoading({ label = t("Loading") }: { label?: string }) {
  const journey = useJourney()
  return (
    <div
      role="status"
      className={cn(
        "flex min-h-[50dvh] flex-1 items-center justify-center gap-3",
        journey && "flex-col",
      )}
    >
      <AceWaiting size={120} />
      <span className="text-ink-muted text-sm">{label}…</span>
    </div>
  )
}

export function PageError({
  message,
  onRetry,
  boxesLink = false,
}: {
  message: string
  onRetry: () => void
  /** Also offer the way back to the boxes (pages about one box). */
  boxesLink?: boolean
}) {
  return (
    <div
      role="alert"
      className="flex min-h-[50dvh] flex-1 flex-col items-center justify-center gap-4 px-6 text-center"
    >
      <p className="max-w-md text-ink-muted">{message}</p>
      <ShimmerButton tone="ghost" onClick={onRetry}>
        {t("Try again")}
      </ShimmerButton>
      {boxesLink && (
        <Link href="/boxes" className="text-[13.5px] text-brand-ink underline underline-offset-4">
          {t("Go to your boxes")}
        </Link>
      )}
    </div>
  )
}

/** Shown above data we already have while the server does not answer. */
export function ConnectionLost({ className }: { className?: string }) {
  return (
    <Notice tone="caution" role="status" className={className}>
      {t("The connection is lost. We keep trying, this page may be out of date.")}
    </Notice>
  )
}
