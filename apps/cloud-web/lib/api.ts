import type { LogoutResponse, PublicConfig, SessionProbeResponse } from "@workspace/cloud-contract"
import { t } from "./i18n"

/**
 * Plain routes of the control plane (they set cookies, so they live outside oRPC). Sign in is a
 * top-level navigation to `/api/auth/sign-in` (see lib/auth.ts), not a fetch.
 * Errors come back as `{ error }` with a matching status.
 */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = (await res.json().catch(() => ({}))) as { error?: string }
  if (!res.ok) {
    const fallback =
      res.status === 429
        ? t("Too many attempts. Wait a minute and try again.")
        : t("Something went wrong.")
    throw new ApiError(data.error ?? fallback, res.status)
  }
  return data as T
}

export const api = {
  config: () => call<PublicConfig>("GET", "/api/config"),
  session: () => call<SessionProbeResponse>("GET", "/api/auth/session"),
  logout: () => call<LogoutResponse>("POST", "/api/auth/logout"),
}

export const configQuery = {
  queryKey: ["config"] as const,
  queryFn: api.config,
  staleTime: Number.POSITIVE_INFINITY,
}
