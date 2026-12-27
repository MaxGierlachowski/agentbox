"use client"

import { cn } from "@workspace/ui/lib/utils"
import Link from "next/link"
import { useBoxes } from "@/lib/boxes"
import { t } from "@/lib/i18n"
import { canManage, useMe } from "@/lib/session"
import { TopBar } from "./brand-link"

/**
 * Top bar of the order flow (frames Cloud 3 and 4). "Step n of 3" counts from the sign up, so it
 * shows for the first box only.
 */
export function FlowBar({
  crumb,
  step,
  boxId,
}: {
  crumb: string
  step: 2 | 3
  boxId?: string | null
}) {
  const boxes = useBoxes().data
  const me = useMe().data
  const first = boxes?.every((b) => b.id === boxId)
  return (
    <div className="relative border-hairline border-b">
      <TopBar
        crumb={crumb}
        actions={
          <>
            {boxes && boxes.length > 0 && (
              <Link href="/boxes" className="rounded hover:text-ink">
                {t("Your boxes")}
              </Link>
            )}
            {boxes && boxes.length > 0 && canManage(me) && (
              <Link href="/billing" className="rounded hover:text-ink max-sm:hidden">
                {t("Billing")}
              </Link>
            )}
            {first && (
              <>
                <span className={cn(boxes?.length && "hidden sm:inline")}>
                  {t("Step {step} of 3", { step })}
                </span>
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
