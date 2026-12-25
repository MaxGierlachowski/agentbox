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
import { type FormEvent, type ReactNode, useState } from "react"
import { errorMessage } from "@/lib/errors"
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
  /** Something above still has to be chosen. */
  disabled?: boolean
  onConfirm: (typed: string) => Promise<unknown>
}) {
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
      <DialogContent className="border-hairline-strong bg-surface-raised p-5 text-ink sm:max-w-md">
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription className="text-ink-muted">{description}</DialogDescription>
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
          <DialogFooter className="gap-2">
            <ShimmerButton type="button" tone="ghost" onClick={() => change(false)}>
              Go back
            </ShimmerButton>
            <ShimmerButton
              type="submit"
              tone="light"
              loading={busy}
              disabled={!matches}
              className={check && "bg-danger text-stage"}
            >
              {confirmLabel}
            </ShimmerButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
