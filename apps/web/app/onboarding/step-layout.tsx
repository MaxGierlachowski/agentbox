"use client"

import { Button } from "@workspace/ui/components/button"
import { Spinner } from "@workspace/ui/components/spinner"
import { ShimmerButton } from "@workspace/ui/composites/onboarding/shimmer-button"
import { ArrowRightIcon } from "lucide-react"
import type { ReactNode } from "react"
import { useWizard } from "./context"

export interface StepLayoutProps {
  title: string
  description: ReactNode
  children: ReactNode
  /** Extra header actions (right of the title). */
  actions?: ReactNode
  onContinue?: () => void | Promise<void>
  continueLabel?: string
  continueDisabled?: boolean
  /** The step's own work is running (saving, suggesting …). */
  pending?: boolean
  /** Hint left of the buttons (e.g. why Continue is disabled). */
  hint?: ReactNode
  /** No Skip or Cancel next to Continue. */
  hideSkip?: boolean
  skipLabel?: string
  /** Replaces Skip, left of Continue. */
  secondary?: ReactNode
}

export function StepLayout({
  title,
  description,
  children,
  actions,
  onContinue,
  continueLabel,
  continueDisabled,
  pending,
  hint,
  hideSkip,
  skipLabel = "Not now",
  secondary,
}: StepLayoutProps) {
  const w = useWizard()
  const busy = pending || w.busy
  const Heading = w.embedded ? "h2" : "h1"
  const label = continueLabel ?? (w.embedded ? "Continue" : "Done")
  const titleId = `step-title-${w.step}`

  return (
    <section aria-labelledby={titleId} className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-2xl space-y-1.5">
          <Heading
            id={titleId}
            className={
              w.embedded
                ? "font-semibold text-[17px] text-ob-ink tracking-tight"
                : "font-semibold text-2xl tracking-tight"
            }
          >
            {title}
          </Heading>
          <p className={w.embedded ? "text-ob-ink-muted text-sm" : "text-muted-foreground"}>
            {description}
          </p>
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
      </div>
      {children}
      <footer
        className={
          w.embedded
            ? "border-ob-hairline border-t pt-4"
            : "fixed inset-x-0 bottom-0 z-20 border-t bg-background/90 backdrop-blur supports-backdrop-filter:bg-background/75"
        }
      >
        <div
          className={
            w.embedded
              ? "flex items-center gap-2"
              : "mx-auto flex max-w-5xl items-center gap-2 px-4 py-3"
          }
        >
          <div
            className={
              w.embedded
                ? "hidden min-w-0 flex-1 truncate text-ob-ink-muted text-sm sm:block"
                : "hidden min-w-0 flex-1 truncate text-muted-foreground text-sm sm:block"
            }
          >
            {hint}
          </div>
          <div className="ml-auto flex items-center gap-2">
            {secondary}
            {!hideSkip && !secondary ? (
              <Button
                variant={w.embedded ? "outline" : "ghost"}
                className={w.embedded ? "h-10 rounded-full px-4" : undefined}
                onClick={() => (w.embedded ? void w.skip() : w.back())}
                disabled={busy}
              >
                {w.embedded ? skipLabel : "Cancel"}
              </Button>
            ) : null}
            {w.embedded ? (
              <ShimmerButton
                onClick={() => void (onContinue ? onContinue() : w.advance())}
                disabled={continueDisabled || busy}
                data-testid="continue"
              >
                {busy ? <Spinner /> : null}
                {label}
                {!busy ? <ArrowRightIcon /> : null}
              </ShimmerButton>
            ) : (
              <Button
                onClick={() => void (onContinue ? onContinue() : w.advance())}
                disabled={continueDisabled || busy}
                data-testid="continue"
              >
                {busy ? <Spinner /> : null}
                {label}
                {!busy ? <ArrowRightIcon /> : null}
              </Button>
            )}
          </div>
        </div>
      </footer>
    </section>
  )
}
