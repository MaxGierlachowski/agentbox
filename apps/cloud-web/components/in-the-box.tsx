"use client"

import type { BoxSettings } from "@workspace/cloud-contract"
import { AceSphere } from "@workspace/ui/composites/stage/ace-sphere"
import { ShimmerButton } from "@workspace/ui/composites/stage/shimmer-button"
import { useState } from "react"
import { isDeleting, useBoxes, useOpenBox } from "@/lib/boxes"
import { t } from "@/lib/i18n"
import { useJourney } from "@/lib/use-config"

/** On every page of the panel: what is set up in the box and not here, with the way there. */
export function InTheBox({
  text,
  links,
}: {
  text: string
  links: [label: string, section: BoxSettings][]
}) {
  const journey = useJourney()
  const boxes = useBoxes(journey).data?.filter((b) => !isDeleting(b) && b.state !== "requested")
  const [chosen, setChosen] = useState<string | null>(null)
  const box =
    boxes?.find((b) => b.id === chosen) ?? boxes?.find((b) => b.openable) ?? boxes?.[0] ?? null
  const open = useOpenBox(box?.id ?? "")
  if (!journey || !boxes || !box) return null
  const busy = open.isPending || open.isSuccess
  const usable = box.openable && box.setup.onboardingComplete
  // A box from before it had a team has no such page.
  const shown = links.filter(([, section]) => section !== "members" || box.membersInBox)
  return (
    <aside
      aria-label={t("Settings in the box")}
      className="grid grid-cols-[auto_1fr] gap-x-3.5 gap-y-3 rounded-3xl border border-[rgba(124,122,255,.25)] bg-brand-soft p-5 sm:grid-cols-[auto_1fr_auto] sm:items-center"
    >
      <AceSphere />
      <div className="min-w-0 text-sm">
        <p className="font-medium">{t("Looking for the settings of Ace?")}</p>
        <p className="mt-0.5 text-ink-muted">{text}</p>
        {boxes.length > 1 && (
          <label className="mt-2 flex items-center gap-2 text-ink-muted">
            {t("Box")}
            <select
              value={box.id}
              onChange={(e) => setChosen(e.target.value)}
              className="h-9 min-w-0 cursor-pointer truncate rounded-lg border border-hairline-strong bg-surface-raised px-2 text-ink"
            >
              {boxes.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {usable ? (
          <p className="mt-2 flex flex-wrap gap-x-5 gap-y-1">
            {shown.map(([label, section]) => (
              <button
                key={section}
                type="button"
                disabled={busy}
                onClick={() => open.mutate(`settings:${section}`)}
                className="min-h-11 cursor-pointer rounded text-brand-ink underline underline-offset-4 disabled:opacity-50 sm:min-h-6"
              >
                {label}
              </button>
            ))}
          </p>
        ) : (
          <p className="mt-2 text-[13px] text-ink-muted">
            {box.state === "stopped"
              ? t("Start {name} to open them.", { name: box.name })
              : box.openable
                ? t("Finish the setup of {name} to open them.", { name: box.name })
                : t("You can open them once {name} is ready.", { name: box.name })}
          </p>
        )}
      </div>
      {usable && (
        <ShimmerButton
          tone="ghost"
          arrow
          className="col-start-2 justify-self-start sm:col-start-3"
          loading={busy}
          onClick={() => open.mutate("settings:overview")}
        >
          {t("Open the box settings")}
        </ShimmerButton>
      )}
    </aside>
  )
}
