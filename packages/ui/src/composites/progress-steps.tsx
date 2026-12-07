import { Spinner } from "@workspace/ui/components/spinner"
import { cn } from "@workspace/ui/lib/utils"
import { CheckIcon } from "lucide-react"

/**
 * Read-only progress of a process the user waits for (a box being created). Steps before
 * `current` are done, `current` spins, the rest wait. `current` past the last step means all done.
 */
export function ProgressSteps({
  steps,
  current,
  className,
}: {
  steps: readonly string[]
  current: number
  className?: string
}) {
  return (
    <ol className={cn("grid gap-2 text-sm", className)} aria-label="Progress">
      {steps.map((step, i) => {
        const state = i < current ? "done" : i === current ? "current" : "todo"
        return (
          <li
            key={step}
            data-state={state}
            aria-current={state === "current" ? "step" : undefined}
            className={cn(
              "flex items-center gap-2.5",
              state === "todo" && "text-muted-foreground",
              state === "current" && "font-medium",
            )}
          >
            <span className="flex size-5 shrink-0 items-center justify-center rounded-full border bg-background">
              {state === "done" ? (
                <CheckIcon className="size-3 text-primary" aria-hidden />
              ) : state === "current" ? (
                <Spinner className="size-3" />
              ) : null}
            </span>
            {step}
          </li>
        )
      })}
    </ol>
  )
}
