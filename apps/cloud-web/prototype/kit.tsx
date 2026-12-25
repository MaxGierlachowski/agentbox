import { ShimmerButton } from "@workspace/ui/composites/stage/shimmer-button"
import { SignalPill } from "@workspace/ui/composites/stage/signal-pill"
import { AgentboxMark, StageTopBar } from "@workspace/ui/composites/stage/stage-top-bar"
import { cn } from "@workspace/ui/lib/utils"
import { type ComponentProps, type ReactNode, useEffect, useId, useState } from "react"
import { currentBox, go, isReady, store, useProto } from "./state"

export { AgentboxMark, cn, ShimmerButton, SignalPill }

export const PLACES = [
  { id: "fsn1", name: "Germany", note: "Central Europe" },
  { id: "hel1", name: "Finland", note: "Northern Europe" },
] as const
export const locationLabel = (l: string) => (l === "hel1" ? "Finland" : "Germany")
const DAY = 86_400_000
export const addDays = (n: number, from = Date.now()) => from + n * DAY
export const shortDate = (d: number) =>
  new Date(d).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })
export const longDate = (d: number) =>
  new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
export const PRICE = 29

/** Renders again every `ms`, for clocks and progress. */
export function useNow(ms = 500) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(t)
  }, [ms])
  return now
}

export function Field({
  label,
  hint,
  error,
  inputClassName,
  suffix,
  autoSize,
  className,
  ...props
}: ComponentProps<"input"> & {
  label: ReactNode
  hint?: ReactNode
  error?: string | null
  inputClassName?: string
  suffix?: ReactNode
  autoSize?: boolean
}) {
  const id = useId()
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="font-medium text-[13.5px]">
          {label}
        </label>
        {hint && <span className="text-right text-[12.5px] text-ink-faint">{hint}</span>}
      </div>
      <div
        className={cn(
          "flex h-12 cursor-text items-center gap-2 rounded-xl border border-hairline-strong bg-surface-sunken px-4 transition-shadow focus-within:border-brand focus-within:shadow-[0_0_0_4px_rgba(124,122,255,.12)]",
          error && "border-danger focus-within:border-danger",
          inputClassName,
        )}
      >
        <input
          id={id}
          className={cn(
            "h-full min-w-0 bg-transparent text-[16px] text-ink outline-none placeholder:text-ink-faint focus-visible:outline-none",
            autoSize ? "field-sizing-content min-w-[3ch] max-w-full" : "flex-1",
          )}
          {...props}
        />
        {suffix}
      </div>
      {error && <p className="text-[13px] text-danger">{error}</p>}
    </div>
  )
}

export function Notice({
  tone = "muted",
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
    />
  )
}

export function TextButton({
  danger,
  className,
  ...props
}: ComponentProps<"button"> & { danger?: boolean }) {
  return (
    <button
      type="button"
      className={cn(
        "min-h-11 cursor-pointer rounded text-[13px] text-ink-muted underline-offset-4 hover:text-ink hover:underline disabled:opacity-50",
        danger && "text-danger hover:text-danger",
        className,
      )}
      {...props}
    />
  )
}

export const LinkButton = ({ className, ...props }: ComponentProps<"button">) => (
  <button
    type="button"
    className={cn("cursor-pointer rounded text-brand-ink underline underline-offset-4", className)}
    {...props}
  />
)

export function Section({
  title,
  description,
  action,
  children,
}: {
  title: string
  description?: ReactNode
  action?: ReactNode
  children?: ReactNode
}) {
  return (
    <section className="rounded-3xl border border-hairline bg-surface-raised p-6 sm:p-7">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="font-[650] text-lg tracking-[-0.02em]">{title}</h2>
          {description && <p className="mt-1 max-w-xl text-ink-muted text-sm">{description}</p>}
        </div>
        {action}
      </div>
      {children && <div className="mt-5">{children}</div>}
    </section>
  )
}

export const List = ({ children }: { children: ReactNode }) => (
  <ul className="divide-y divide-hairline rounded-2xl border border-hairline">{children}</ul>
)

export function Row({
  icon,
  title,
  meta,
  action,
}: {
  icon: ReactNode
  title: ReactNode
  meta: ReactNode
  action?: ReactNode
}) {
  return (
    <li className="flex flex-wrap items-center gap-3.5 px-4 py-3">
      <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-xl border border-hairline-strong bg-surface-sunken text-ink-muted">
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <p className="font-medium text-sm">{title}</p>
        <p className="text-ink-faint text-xs">{meta}</p>
      </div>
      {action}
    </li>
  )
}

/** A dialog in the page's own shadow root. */
export function Dialog({
  title,
  description,
  onClose,
  children,
}: {
  title: string
  description?: ReactNode
  onClose: () => void
  children?: ReactNode
}) {
  return (
    <div className="proto-fade fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-5 backdrop-blur-sm">
      <button type="button" aria-label="Close" className="absolute inset-0" onClick={onClose} />
      <div
        role="dialog"
        aria-modal
        aria-label={title}
        className="proto-pop relative flex max-h-full w-full max-w-md flex-col gap-4 overflow-y-auto rounded-2xl border border-hairline-strong bg-surface-raised p-5"
      >
        <div>
          <h2 className="font-semibold text-lg leading-tight">{title}</h2>
          {description && <p className="mt-2 text-ink-muted text-sm">{description}</p>}
        </div>
        {children}
      </div>
    </div>
  )
}

export function Confirm({
  title,
  description,
  alternative,
  typed: expected,
  label,
  confirmLabel,
  onConfirm,
  onClose,
}: {
  title: string
  description: ReactNode
  alternative?: ReactNode
  typed?: string
  label?: string
  confirmLabel: string
  onConfirm: () => void
  onClose: () => void
}) {
  const [typed, setTyped] = useState("")
  const matches = !expected || typed.trim().toLowerCase() === expected.toLowerCase()
  return (
    <Dialog title={title} description={description} onClose={onClose}>
      {alternative}
      {expected && (
        <Field
          label={label}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
          placeholder={expected}
        />
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <ShimmerButton tone="ghost" onClick={onClose}>
          Go back
        </ShimmerButton>
        <ShimmerButton
          tone="light"
          disabled={!matches}
          className={cn(expected && "bg-danger text-stage")}
          onClick={() => {
            onConfirm()
            onClose()
          }}
        >
          {confirmLabel}
        </ShimmerButton>
      </div>
    </Dialog>
  )
}

/** What a real page behind a link would show, for links that leave the product. */
let showNote: (note: { title: string; text: string } | null) => void = () => {}
export const outside = (title: string, text: string) => showNote({ title, text })
let showToast: (text: string) => void = () => {}
export const toast = (text: string) => showToast(text)
export function Notes() {
  const [note, setNote] = useState<{ title: string; text: string } | null>(null)
  const [text, setText] = useState("")
  showNote = setNote
  showToast = setText
  useEffect(() => {
    if (!text) return
    const t = setTimeout(() => setText(""), 3500)
    return () => clearTimeout(t)
  }, [text])
  return (
    <>
      {note && (
        <Dialog title={note.title} description={note.text} onClose={() => setNote(null)}>
          <ShimmerButton tone="light" className="self-end" onClick={() => setNote(null)}>
            Close
          </ShimmerButton>
        </Dialog>
      )}
      {text && (
        <p
          role="status"
          className="proto-pop fixed bottom-6 left-1/2 z-50 w-max max-w-[90vw] -translate-x-1/2 rounded-xl border border-hairline-strong bg-surface-raised px-4 py-3 text-sm shadow-2xl"
        >
          {text}
        </p>
      )}
    </>
  )
}

/** Into the box: its app, or one page of its settings. */
export function openBox(settings?: string) {
  const s = store.get()
  const box = currentBox(s)
  if (!box) return
  if (box.stopped) return toast(`${box.name} is stopped. Start it first.`)
  if (!isReady(box)) return go("building")
  if (!box.setup) return go("intro")
  go("app", { settings: settings ?? null })
}

export function TopBar({
  crumb,
  actions,
  onHome,
}: {
  crumb: string
  actions?: ReactNode
  onHome?: () => void
}) {
  return (
    <StageTopBar
      crumb={crumb}
      home={(brand) => (
        <button
          type="button"
          className="flex cursor-pointer items-center gap-2.5 rounded"
          onClick={
            onHome ?? (() => outside("The Agentbox website", "The logo leads to agentbox.mxgi.io."))
          }
        >
          {brand}
        </button>
      )}
      actions={actions}
    />
  )
}

/** The first order counts from the sign up. */
export function FlowBar({ crumb, step }: { crumb: string; step: 2 | 3 }) {
  const { boxes } = useProto()
  const first = step === 2 ? boxes.length === 0 : boxes.length < 2
  return (
    <div className="relative border-hairline border-b">
      <TopBar
        crumb={crumb}
        actions={
          <>
            {boxes.length > 0 && (
              <button
                type="button"
                className="cursor-pointer rounded hover:text-ink"
                onClick={() => go("saas", { page: "boxes" })}
              >
                Your boxes
              </button>
            )}
            {first && (
              <>
                <span>Step {step} of 3</span>
                <span aria-hidden className="hidden gap-1 sm:inline-flex">
                  {[1, 2, 3].map((n) => (
                    <i
                      key={n}
                      className={cn(
                        "h-1 w-[22px] rounded-sm",
                        n < step ? "bg-live" : n === step ? "bg-brand" : "bg-hairline-strong",
                      )}
                    />
                  ))}
                </span>
              </>
            )}
          </>
        }
      />
    </div>
  )
}
