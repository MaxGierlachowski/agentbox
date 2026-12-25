import type { AuthErrorCode, SignInMode } from "@workspace/cloud-contract"

/** `next` when it is a path on this site, else null. */
export const safeNext = (next: string | null | undefined) =>
  next && /^\/(?![/\\])/.test(next) ? next : null

/** Top-level navigation to Logto through the control plane (ADR 0019). */
export function signInHref(mode: SignInMode, next?: string | null) {
  const query = new URLSearchParams({ mode })
  const path = safeNext(next)
  if (path) query.set("next", path)
  return `/api/auth/sign-in?${query}`
}

/** The sign in page for someone who is signed out here, back to this page afterwards. */
export function loginHere() {
  const { pathname, search } = window.location
  if (pathname === "/") return "/login"
  return `/login?${new URLSearchParams({ expired: "1", next: `${pathname}${search}` })}`
}

/** Text for `/login?error= after a failed sign in (`AuthErrorCode`). */
export const AUTH_ERRORS: Record<AuthErrorCode, string> = {
  unavailable: "Sign in is being set up. Check back soon.",
  expired:
    "This sign in took too long or was started in another browser. Start again from this page.",
  denied: "Sign in was canceled. Continue when you are ready.",
  failed: "We could not complete the sign in. Try again in a moment.",
  email: "Your account needs an email address. Sign up with your email and try again.",
  not_invited:
    "This is a test version for invited people only. Sign in with an invited email address.",
  disposable: "Use a permanent email address. Throwaway addresses cannot start a trial.",
  conflict:
    "This email address already belongs to another Agentbox account. Sign in with that account or write to support.",
  rate: "Too many sign in attempts from your network. Try again in 15 minutes.",
}

export function authErrorMessage(code: string | null): string | null {
  if (!code) return null
  return code in AUTH_ERRORS ? AUTH_ERRORS[code as AuthErrorCode] : AUTH_ERRORS.failed
}
