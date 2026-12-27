import type { ReactNode } from "react"
import { errorMessage } from "@/lib/errors"
import { t } from "@/lib/i18n"
import { Notice } from "./field"

/** A bordered list with its loading and error state (sessions, people). */
export function List({
  loading,
  error,
  children,
}: {
  loading: boolean
  error: unknown
  children: ReactNode
}) {
  if (loading) return <p className="text-ink-muted text-sm">{t("Loading…")}</p>
  if (error)
    return (
      <Notice tone="danger" role="alert">
        {errorMessage(error)}
      </Notice>
    )
  return <ul className="divide-y divide-hairline rounded-2xl border border-hairline">{children}</ul>
}

export function Row({
  icon,
  title,
  meta,
  action,
}: {
  icon: ReactNode
  title: ReactNode
  meta: string
  action?: ReactNode
}) {
  return (
    <li className="flex flex-wrap items-center gap-3.5 px-4 py-3">
      <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-xl border border-hairline-strong bg-surface-sunken text-ink-muted">
        {icon}
      </span>
      {/* On a phone wide actions go below instead of squeezing the text. */}
      <div className="min-w-32 flex-1 sm:min-w-0">
        <p className="font-medium text-sm">{title}</p>
        <p className="text-ink-faint text-xs">{meta}</p>
      </div>
      {action}
    </li>
  )
}
