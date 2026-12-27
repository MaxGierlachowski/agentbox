import type { BoxProgress } from "@workspace/cloud-contract"
import { Check, LoaderCircle, X } from "lucide-react"
import { t } from "@/lib/i18n"

export type Status = BoxProgress["steps"][number]["status"]

export function StepIcon({ status }: { status: Status }) {
  if (status === "done") return <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-live" />
  if (status === "failed") return <X aria-hidden className="mt-0.5 size-4 shrink-0 text-danger" />
  if (status === "running")
    return (
      <LoaderCircle
        aria-hidden
        className="mt-0.5 size-4 shrink-0 animate-spin text-brand-ink motion-reduce:animate-none"
      />
    )
  return (
    <span aria-hidden className="mt-0.5 flex size-4 shrink-0 items-center justify-center">
      <i className="size-1.5 rounded-full bg-ink-faint" />
    </span>
  )
}

/** `live`: light runs along the bar, so a long step does not look stuck. */
export function BuildBar({ share, live = false }: { share: number; live?: boolean }) {
  return (
    <div
      role="progressbar"
      aria-label={t("Build progress")}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.floor(share * 100)}
      className="h-1.5 overflow-hidden rounded-full bg-hairline"
    >
      <i
        className="relative block h-full overflow-hidden rounded-full bg-[linear-gradient(90deg,var(--brand),#c4c3ff)] shadow-[0_0_16px_var(--brand-glow)] transition-[width] duration-1000 ease-linear"
        style={{ width: `${share * 100}%` }}
      >
        {live && share < 1 && <span className="stage-shine" />}
      </i>
    </div>
  )
}
