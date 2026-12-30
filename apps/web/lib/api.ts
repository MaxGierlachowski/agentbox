import type {
  ClaimRequest,
  Joined,
  JoinOffer,
  JoinRefusal,
  LoginRequest,
} from "@workspace/contract"
import { serverText, t } from "./i18n"

/**
 * Plain (non-oRPC) routes. They set or clear the session cookie, so they are not part of the
 * contract. Errors come back as `{ error }` with 400/401/404/409/429.
 */

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Why a link does not work. */
    readonly reason?: JoinRefusal["reason"],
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
  const data = (await res.json().catch(() => ({}))) as Partial<JoinRefusal>
  if (!res.ok) {
    const message =
      res.status === 429
        ? t("Too many attempts. Try again in a few minutes.")
        : serverText(data.error ?? "Something went wrong. Try again.")
    throw new ApiError(message, res.status, data.reason)
  }
  return data as T
}

export const api = {
  setupStatus: () => call<{ claimed: boolean }>("GET", "/api/setup/status"),
  claim: (input: ClaimRequest) => call<{ ok: boolean }>("POST", "/api/setup/claim", input),
  login: (input: LoginRequest) => call<{ ok: boolean }>("POST", "/api/auth/login", input),
  reset: (input: { otp: string; password: string }) =>
    call<{ ok: boolean }>("POST", "/api/auth/reset", input),
  joinLook: (code: string) => call<JoinOffer>("POST", "/api/join/look", { code }),
  join: (input: { code: string; name: string; login: string; password: string }) =>
    call<Joined>("POST", "/api/join/redeem", input),
  joinPassword: (input: { code: string; password: string }) =>
    call<{ ok: boolean }>("POST", "/api/join/password", input),
  logout: () => call<{ ok: boolean }>("POST", "/auth/logout"),
}

export const setupStatusQuery = {
  queryKey: ["setup-status"] as const,
  queryFn: api.setupStatus,
  staleTime: 60_000,
}

/** The words of a one-time code, however they were typed. */
export const plainOtp = (typed: string) =>
  typed
    .trim()
    .toLowerCase()
    .split(/[\s-]+/)
    .join("-")

/** A path on this box, as the browser itself reads it; anything else is null. */
export function safeNext(next: string | null | undefined): string | null {
  if (!next?.startsWith("/") || !URL.canParse(next, location.origin)) return null
  const url = new URL(next, location.origin)
  // `/.//host` stays on this origin, but its path alone would lead to `host`.
  if (url.origin !== location.origin || url.pathname.startsWith("//")) return null
  return url.pathname + url.search + url.hash
}

/** Paths served by other apps on this origin need a full page load. */
export const isExternalPath = (path: string) =>
  /^\/(hermes|browser|api|auth|webhooks)(\/|$)/.test(path)

/** Whether agentbox-ui is up; while it is not, Caddy answers with an error in its place. */
export const appAnswers = () =>
  fetch("/hermes/", { cache: "no-store" }).then(
    (res) => res.ok,
    () => false,
  )

export function go(path: string) {
  window.location.assign(path)
}
