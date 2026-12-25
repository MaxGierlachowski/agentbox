import { cn } from "@workspace/ui/lib/utils"
import { type ComponentProps, type ReactNode, useId } from "react"

/** A labelled stage input. Hint and error are linked with aria-describedby. */
export function Field({
  label,
  hint,
  error,
  className,
  inputClassName,
  suffix,
  autoSize,
  ...props
}: ComponentProps<"input"> & {
  label: ReactNode
  hint?: ReactNode
  error?: string | null
  inputClassName?: string
  suffix?: ReactNode
  /** Size the input to its text so the suffix follows it (box name + domain). */
  autoSize?: boolean
}) {
  const id = useId()
  const hintId = hint ? `${id}-hint` : undefined
  const errorId = error ? `${id}-error` : undefined
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="font-medium text-[13.5px]">
          {label}
        </label>
        {hint && (
          <span id={hintId} className="text-right text-[12.5px] text-ink-faint">
            {hint}
          </span>
        )}
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: mouse only convenience, the input itself is focusable */}
      <div
        onMouseDown={(e) => {
          if (e.target !== e.currentTarget) return
          e.preventDefault()
          document.getElementById(id)?.focus()
        }}
        className={cn(
          "flex h-12 cursor-text items-center gap-2 rounded-xl border border-hairline-strong bg-surface-sunken px-4 transition-shadow focus-within:border-brand focus-within:shadow-[0_0_0_4px_rgba(124,122,255,.12)]",
          error && "border-danger focus-within:border-danger",
          inputClassName,
        )}
      >
        <input
          id={id}
          aria-invalid={error ? true : undefined}
          aria-describedby={[hintId, errorId].filter(Boolean).join(" ") || undefined}
          className={cn(
            "h-full min-w-0 bg-transparent text-[15px] text-ink outline-none placeholder:text-ink-faint focus-visible:outline-none",
            autoSize ? "field-sizing-content min-w-[3ch] max-w-full" : "flex-1",
          )}
          {...props}
        />
        {suffix}
      </div>
      {error && (
        <p id={errorId} className="text-[13px] text-danger">
          {error}
        </p>
      )}
    </div>
  )
}

/** Like Field, for longer text. */
export function TextField({
  label,
  hint,
  ...props
}: ComponentProps<"textarea"> & { label: ReactNode; hint?: ReactNode }) {
  const id = useId()
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="font-medium text-[13.5px]">
        {label}
      </label>
      <textarea
        id={id}
        aria-describedby={hint ? `${id}-hint` : undefined}
        className="field-sizing-content min-h-24 rounded-xl border border-hairline-strong bg-surface-sunken px-4 py-3 text-[15px] text-ink leading-relaxed outline-none placeholder:text-ink-faint focus-visible:border-brand focus-visible:shadow-[0_0_0_4px_rgba(124,122,255,.12)]"
        {...props}
      />
      {hint && (
        <p id={`${id}-hint`} className="text-[12.5px] text-ink-faint">
          {hint}
        </p>
      )}
    </div>
  )
}

/** Inline notice for errors and hints that are not tied to one field. */
export function Notice({
  tone = "muted",
  children,
  className,
  ...props
}: ComponentProps<"div"> & { tone?: "muted" | "caution" | "danger" | "live" }) {
  return (
    <div
      className={cn(
        "rounded-xl border px-3.5 py-3 text-[13px] leading-relaxed",
        tone === "muted" && "border-hairline bg-surface-sunken text-ink-muted",
        tone === "caution" && "border-[rgba(245,158,11,.3)] bg-caution-soft text-ink",
        tone === "danger" && "border-[rgba(248,113,113,.3)] bg-danger-soft text-ink",
        tone === "live" && "border-[rgba(52,211,153,.25)] bg-live-soft text-ink",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  )
}
