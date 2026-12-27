"use client"

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog"
import { ShimmerButton } from "@workspace/ui/composites/stage/shimmer-button"
import { cn } from "@workspace/ui/lib/utils"
import { type FormEvent, type ReactNode, useState } from "react"
import { errorMessage } from "@/lib/errors"
import { t } from "@/lib/i18n"
import { useJourney } from "@/lib/use-config"
import { Field, Notice } from "./field"

/**
 * Confirms an action. Destructive ones pass `typed`: the button stays disabled until the word (a
 * box name, an email) is typed. Errors from the action show inside the dialog.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  alternative,
  typed: check,
  confirmLabel,
  cancelLabel = t("Cancel"),
  danger = Boolean(check),
  disabled = false,
  onConfirm,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description: ReactNode
  /** What to choose first, or a milder way to get what the person may want. */
  alternative?: ReactNode
  typed?: { expected: string; label: string }
  confirmLabel: string
  /** Only in the new journey, before it the button says "Go back". */
  cancelLabel?: string
  /** Ends or deletes something: a red button. Before the new journey only `typed` decides. */
  danger?: boolean
  /** Something above still has to be chosen. */
  disabled?: boolean
  onConfirm: (typed: string) => Promise<unknown>
}) {
  const journey = useJourney()
  const [typed, setTyped] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const matches =
    !disabled && (!check || typed.trim().toLowerCase() === check.expected.toLowerCase())

  function change(next: boolean) {
    if (busy) return
    if (!next) {
      setTyped("")
      setError(null)
    }
    onOpenChange(next)
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!matches) return
    setBusy(true)
    setError(null)
    try {
      await onConfirm(check?.expected ?? "")
      setBusy(false)
      setTyped("")
      onOpenChange(false)
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogContent
        showCloseButton={!journey}
        className={cn(
          "border-hairline-strong bg-surface-raised p-5 text-ink sm:max-w-md",
          journey && "rounded-[22px] p-7 sm:max-w-[440px]",
        )}
      >
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle className={cn(journey && "font-[650] text-xl")}>{title}</DialogTitle>
            <DialogDescription className={cn("text-ink-muted", journey && "leading-[22px]")}>
              {description}
            </DialogDescription>
          </DialogHeader>
          {alternative}
          {check && (
            <Field
              label={check.label}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="none"
              placeholder={check.expected}
            />
          )}
          {error && (
            <Notice tone="danger" role="alert">
              {error}
            </Notice>
          )}
          <DialogFooter
            className={cn(
              "gap-2",
              journey && "m-0 flex-row justify-end gap-2.5 border-0 bg-transparent p-0 pt-2",
            )}
          >
            <ShimmerButton type="button" tone="ghost" onClick={() => change(false)}>
              {journey ? cancelLabel : t("Go back")}
            </ShimmerButton>
            <ShimmerButton
              type="submit"
              tone={journey && !danger ? "brand" : "light"}
              loading={busy}
              disabled={!matches}
              className={cn((journey ? danger : check) && "bg-danger text-stage")}
            >
              {confirmLabel}
            </ShimmerButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
