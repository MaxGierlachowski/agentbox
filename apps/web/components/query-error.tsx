"use client"

import { ErrorState } from "@workspace/ui/composites/error-state"
import { errorMessage } from "@/lib/errors"
import { t } from "@/lib/i18n"

/** Network and parse failures say nothing useful; anything else is the server's own message. */
function plainMessage(error: unknown) {
  const message = errorMessage(error)
  return /fetch|network|parse response/i.test(message)
    ? t("The box did not answer. It may be restarting; try again in a moment.")
    : message
}

/** ErrorState wired to a TanStack query: shows its error and refetches on Retry. */
export function QueryError({
  query,
  title,
  className,
}: {
  query: { error: unknown; isFetching: boolean; refetch: () => unknown }
  title: string
  className?: string
}) {
  return (
    <ErrorState
      title={title}
      message={plainMessage(query.error)}
      retryLabel={t("Retry")}
      onRetry={() => void query.refetch()}
      retrying={query.isFetching}
      className={className}
    />
  )
}
