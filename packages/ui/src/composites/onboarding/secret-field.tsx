"use client"

import { cn } from "@workspace/ui/lib/utils"
import { LockIcon } from "lucide-react"
import { type FormEvent, type ReactNode, useState } from "react"

/**
 * A write-only secret: lock, masked mono input and an inline Save. The value is cleared after a
 * save and never shown again. `onSave` may return `false` (or reject) when saving failed: the
 * value then stays, so a retry does not mean pasting the key again.
 */
export function SecretField({
  id,
  label,
  placeholder,
  aside,
  hint,
  minLength = 8,
  pending = false,
  error,
  action = "Save",
  onValueChange,
  onSave,
}: {
  id: string
  label: ReactNode
  placeholder?: string
  aside?: ReactNode
  hint?: ReactNode
  minLength?: number
  pending?: boolean
  error?: ReactNode
  /** Label of the submit button. */
  action?: string
  onValueChange?: (value: string) => void
  onSave: (value: string) => unknown
}) {
  const [value, setValue] = useState("")
  const ok = value.trim().length >= minLength && !pending
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!ok) return
    const saved = await Promise.resolve(onSave(value.trim())).then(
      (r) => r !== false,
      () => false,
    )
    if (saved) setValue("")
  }
  return (
    <form className="space-y-2" onSubmit={(e) => void submit(e)} data-slot="secret-field">
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="font-medium text-ob-ink text-sm">
          {label}
        </label>
        {aside}
      </div>
      <div
        className={cn(
          "flex items-center gap-2 rounded-xl border border-ob-hairline-strong bg-ob-surface-sunken py-1 pr-1 pl-3 transition-colors focus-within:border-ob-brand/60",
          error && "border-destructive/60",
        )}
      >
        <LockIcon className="size-4 shrink-0 text-ob-ink-muted" aria-hidden />
        <input
          id={id}
          type="password"
          value={value}
          onChange={(e) => {
            setValue(e.target.value)
            onValueChange?.(e.target.value)
          }}
          placeholder={placeholder}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={error ? true : undefined}
          aria-describedby={error || hint ? `${id}-note` : undefined}
          className="h-9 min-w-0 flex-1 bg-transparent font-mono text-base text-ob-ink outline-none placeholder:text-ob-ink-muted sm:text-sm"
        />
        <button
          type="submit"
          disabled={!ok}
          className="h-8 shrink-0 rounded-lg bg-ob-ink px-3 font-medium text-ob-stage text-sm outline-none focus-visible:ring-3 focus-visible:ring-ob-brand/60 disabled:opacity-40"
        >
          {pending ? "Checking…" : action}
        </button>
      </div>
      {error ? (
        <p id={`${id}-note`} className="text-destructive text-xs" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-note`} className="text-ob-ink-muted text-xs">
          {hint}
        </p>
      ) : null}
    </form>
  )
}
