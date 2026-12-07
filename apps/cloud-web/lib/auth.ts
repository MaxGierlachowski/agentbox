/** Why a sign-in failed: the api redirects to `/?auth_error=<code>`. */
const AUTH_ERRORS: Record<string, string> = {
  link_invalid: "That sign-in link is used up or has expired. Request a new one below.",
  github_unavailable: "GitHub sign-in is not available right now. Use your email instead.",
  github_failed: "GitHub sign-in did not finish. Try again, or use your email instead.",
  github_conflict:
    "That GitHub account is linked to a different account here. Sign in with your email instead.",
  email_blocked: "Please sign in with a permanent email address.",
}

export const authErrorMessage = (code: string) =>
  AUTH_ERRORS[code] ?? "Sign-in did not work. Please try again."

/** `/sign-in/` with `next` when there is somewhere to go back to. */
export const signInPath = (next: string | null) =>
  next && next !== "/" ? `/sign-in/?next=${encodeURIComponent(next)}` : "/sign-in/"
