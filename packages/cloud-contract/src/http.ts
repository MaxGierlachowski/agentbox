import { z } from "zod"

/**
 * Bodies of the plain Hono routes listed in `contract.ts` (they set cookies or redirect, so they
 * live outside oRPC). JSON routes answer errors as `{ error }` with a matching HTTP status.
 *
 * Sign in runs through Logto (ADR 0019), as an OIDC authorization code flow with PKCE:
 * - `GET /api/auth/sign-in?mode=signIn|signUp&next=/path` redirects to Logto (`signUp` opens the
 *   registration screen). `next` must be a same-origin path; anything else is ignored.
 * - `GET /api/auth/callback` (Logto redirects here) sets the session cookie and redirects to
 *   `next` or `/`; on failure to `/login?error=<AuthErrorCode>`.
 */

export const SignInMode = z.enum(["signIn", "signUp"])
export type SignInMode = z.infer<typeof SignInMode>

/** Query of `GET /api/auth/sign-in`. */
export const SignInQuery = z.object({
  mode: SignInMode.default("signIn"),
  next: z.string().max(512).optional(),
})
export type SignInQuery = z.infer<typeof SignInQuery>

/**
 * `?error=` on `/login` after a failed sign in:
 * - `unavailable` sign in is not configured on the server
 * - `expired` the sign in took too long, was already used or started in another browser
 * - `denied` the sign in was canceled at Logto
 * - `failed` Logto could not be reached or answered something we could not verify
 * - `email` the Logto account has no email address
 * - `disposable` the email address is a throwaway address
 * - `conflict` the email address belongs to another Agentbox account
 * - `rate` too many sign in attempts from this network
 */
export const AuthErrorCode = z.enum([
  "unavailable",
  "expired",
  "denied",
  "failed",
  "email",
  "disposable",
  "not_invited",
  "conflict",
  "rate",
])
export type AuthErrorCode = z.infer<typeof AuthErrorCode>

/**
 * `POST /api/auth/logout`: ends the Agentbox session. The panel then navigates to
 * `endSessionUrl` (Logto's end session endpoint, back to `/login`) to end the Logto session too;
 * null when Logto is not configured.
 */
export const LogoutResponse = z.object({
  ok: z.literal(true),
  endSessionUrl: z.string().nullable(),
})
export type LogoutResponse = z.infer<typeof LogoutResponse>

/** `GET /api/config`: public settings so the panel can adapt. */
export const PublicConfig = z.object({
  /** false until Logto is configured: `/login` and `/signup` say sign in is being set up. */
  authConfigured: z.boolean(),
  /** Logto Account Center: password, passkeys, two-factor and email change. Null without Logto. */
  accountUrl: z.string().nullable(),
  billingConfigured: z.boolean(),
  environment: z.enum(["production", "development"]),
  /** Boxes live at `<name>.<boxDomain>`. */
  boxDomain: z.string(),
  /** We send emails (box ready, trial reminder, failed payment). */
  emailConfigured: z.boolean(),
  /** A Claude sign in is enough to set up a box; otherwise Ace needs an API key. */
  planForAce: z.boolean(),
  /** The new journey is on (Worker variable `JOURNEY`). */
  journey: z.boolean(),
})
export type PublicConfig = z.infer<typeof PublicConfig>

/** `GET /api/auth/session`: always 200, so signed-out pages need no 401. */
export const SessionProbeResponse = z.object({ signedIn: z.boolean() })
export type SessionProbeResponse = z.infer<typeof SessionProbeResponse>

/**
 * `POST /api/dev/start-trial` (only when ENVIRONMENT=development, 404 otherwise): marks the
 * caller's box as trialing like the Stripe webhook would. Answers `{ ok: true }`.
 */
export const DevStartTrialRequest = z.object({ boxId: z.string().min(1).max(100) })
export type DevStartTrialRequest = z.infer<typeof DevStartTrialRequest>

export const ErrorResponse = z.object({ error: z.string() })
