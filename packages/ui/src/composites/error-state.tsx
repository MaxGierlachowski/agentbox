import { Alert, AlertAction, AlertDescription, AlertTitle } from "@workspace/ui/components/alert"
import { Button } from "@workspace/ui/components/button"
import { Spinner } from "@workspace/ui/components/spinner"
import { cn } from "@workspace/ui/lib/utils"
import { CircleAlertIcon, RotateCwIcon } from "lucide-react"
import type { ReactNode } from "react"

/** A query that could not load, with a Retry button. Use it where a skeleton would otherwise stay. */
export function ErrorState({
  title = "Could not load this",
  message,
  onRetry,
  retryLabel = "Retry",
  retrying,
  className,
}: {
  title?: ReactNode
  /** What went wrong, in plain words (the server's message is fine). */
  message?: ReactNode
  onRetry?: () => void
  retryLabel?: string
  retrying?: boolean
  className?: string
}) {
  return (
    <Alert variant="destructive" className={cn("py-3", className)} data-testid="error-state">
      <CircleAlertIcon aria-hidden />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        {message ?? "Check that the box is reachable, then retry."}
      </AlertDescription>
      {onRetry ? (
        <AlertAction className="top-2.5">
          <Button size="sm" variant="outline" onClick={onRetry} disabled={retrying}>
            {retrying ? <Spinner /> : <RotateCwIcon />}
            {retryLabel}
          </Button>
        </AlertAction>
      ) : null}
    </Alert>
  )
}
