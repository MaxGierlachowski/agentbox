"use client"

import { cn } from "@workspace/ui/lib/utils"
import { ArrowUpIcon, LockIcon } from "lucide-react"
import type * as React from "react"
import { type ReactNode, useId, useLayoutEffect, useRef } from "react"

/**
 * The chat composer: a growing textarea, tool buttons bottom left, a round send button. Enter
 * sends, Shift+Enter breaks the line.
 */
export function PromptInput({
  value,
  onChange,
  onSubmit,
  placeholder,
  disabled = false,
  canSubmit = true,
  tools,
  note,
  label = "Message",
  className,
  textareaProps,
}: {
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
  placeholder?: string
  disabled?: boolean
  canSubmit?: boolean
  tools?: ReactNode
  /** Line under the box, with a lock. */
  note?: ReactNode
  label?: string
  className?: string
  textareaProps?: Record<`data-${string}`, string>
}) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const id = useId()
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = "auto"
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`
  }, [value])
  const ready = !disabled && canSubmit && value.trim().length > 0
  return (
    <div className={cn("space-y-2", className)} data-slot="prompt-input">
      <form
        className="rounded-[20px] border border-ob-hairline-strong bg-ob-surface-raised p-3 shadow-[0_20px_60px_-20px_rgb(0_0_0/0.8)] transition-colors focus-within:border-ob-brand/60"
        onSubmit={(e) => {
          e.preventDefault()
          if (ready) onSubmit()
        }}
      >
        <label htmlFor={id} className="sr-only">
          {label}
        </label>
        <textarea
          id={id}
          ref={ref}
          rows={1}
          value={value}
          disabled={disabled}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              if (ready) onSubmit()
            }
          }}
          className="block max-h-40 min-h-7 w-full resize-none bg-transparent px-1.5 py-0.5 text-[15px] text-ob-ink outline-none placeholder:text-ob-ink-muted disabled:cursor-not-allowed"
          {...textareaProps}
        />
        <div className="mt-2 flex items-center gap-1">
          {tools}
          <button
            type="submit"
            aria-label="Send"
            disabled={!ready}
            className="ml-auto flex size-9 items-center justify-center rounded-full bg-ob-ink text-ob-stage outline-none transition-opacity focus-visible:ring-3 focus-visible:ring-ob-brand/60 disabled:bg-ob-ink-faint disabled:opacity-60"
          >
            <ArrowUpIcon className="size-4" aria-hidden />
          </button>
        </div>
      </form>
      {note ? (
        <p className="flex items-center justify-center gap-1.5 text-center text-ob-ink-muted text-xs">
          <LockIcon className="size-3 shrink-0" aria-hidden />
          {note}
        </p>
      ) : null}
    </div>
  )
}

/** Icon button for the composer's tool row. */
export function PromptTool({
  className,
  type = "button",
  ...props
}: React.ComponentProps<"button">) {
  return (
    <button
      type={type}
      className={cn(
        "flex size-8 items-center justify-center rounded-lg text-ob-ink-muted outline-none transition-colors hover:bg-ob-hairline hover:text-ob-ink focus-visible:ring-3 focus-visible:ring-ob-brand/60 disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-4",
        className,
      )}
      {...props}
    />
  )
}
