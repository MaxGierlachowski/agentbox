import { cn } from "@workspace/ui/lib/utils"
import type { ReactNode } from "react"
import { TopBar } from "./brand-link"

/** Top bar of the signup flow (frames Cloud 3 and 4) with "Step n of 3". */
export function FlowBar({
  crumb,
  step,
  note,
}: {
  crumb: string
  step?: 1 | 2 | 3
  note?: ReactNode
}) {
  return (
    <div className="relative border-hairline border-b">
      <TopBar
        crumb={crumb}
        actions={
          step ? (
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
          ) : (
            note && <span className="hidden text-right md:inline">{note}</span>
          )
        }
      />
    </div>
  )
}
