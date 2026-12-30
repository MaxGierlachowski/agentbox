import { t } from "./i18n"

export const isUnauthorized = (error: unknown) =>
  typeof error === "object" && error !== null && "status" in error && error.status === 401

/** fetch() rejects with these when the request never got an answer (offline, box restarting). */
const NETWORK =
  /^(failed to fetch|networkerror when attempting to fetch resource\.?|load failed|network request failed)$/i

export const errorMessage = (error: unknown) =>
  error instanceof Error
    ? NETWORK.test(error.message)
      ? t("The box cannot be reached. Check your connection and try again.")
      : error.message
    : typeof error === "string"
      ? error
      : t("Something went wrong")
