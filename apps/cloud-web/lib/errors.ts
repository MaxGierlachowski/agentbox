import { ORPCError } from "@orpc/client"
import { serverText, t } from "./i18n"

/** fetch() rejects with a TypeError when the request never got an answer (offline, DNS, CORS). */
export const isNetworkError = (error: unknown) =>
  error instanceof Error &&
  /^(failed to fetch|networkerror when attempting to fetch resource\.?|load failed|network request failed)$/i.test(
    error.message,
  )

export const errorMessage = (error: unknown, fallback = t("Something went wrong. Try again.")) => {
  if (isNetworkError(error))
    return t("Agentbox Cloud cannot be reached. Check your connection and try again.")
  if (error instanceof ORPCError && error.status >= 500 && /internal/i.test(error.message))
    return fallback
  return error instanceof Error && error.message ? serverText(error.message) : fallback
}

export const isUnauthorized = (error: unknown) =>
  error instanceof ORPCError && (error.status === 401 || error.code === "UNAUTHORIZED")
