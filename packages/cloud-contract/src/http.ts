import { z } from "zod"
import { NextStep } from "./domain"

/**
 * Bodies of the plain Hono routes listed in `contract.ts` (they set cookies, so they live outside
 * oRPC). Every route answers errors as `{ error }` with a matching HTTP status (400, 401, 403,
 * 409, 429, 503). Turnstile tokens go in `turnstileToken` or the `X-Turnstile-Token` header.
 */

/** `POST /api/auth/passkey/register/options`: signup when signed out, add a passkey when signed in. */
export const RegisterOptionsRequest = z.object({
  email: z.email().max(254).optional(),
  name: z.string().trim().min(1).max(80).optional(),
  turnstileToken: z.string().max(4096).optional(),
})
export type RegisterOptionsRequest = z.infer<typeof RegisterOptionsRequest>

/** `POST /api/auth/passkey/login/options`. */
export const LoginOptionsRequest = z.object({ email: z.email().max(254).optional() })

/**
 * Answer of both `options` routes: pass `options` to `@simplewebauthn/browser`
 * (`startRegistration({ optionsJSON })` / `startAuthentication({ optionsJSON })`) and send the
 * result back with the `flowId` to the matching `verify` route within 5 minutes.
 */
export const PasskeyOptionsResponse = z.object({
  flowId: z.string(),
  options: z.record(z.string(), z.unknown()),
})
export type PasskeyOptionsResponse = z.infer<typeof PasskeyOptionsResponse>

/** `POST /api/auth/passkey/register/verify` and `.../login/verify`. */
export const PasskeyVerifyRequest = z.object({
  flowId: z.string().max(100),
  response: z.record(z.string(), z.unknown()),
  /** Optional passkey name shown in the account page (register only). */
  label: z.string().trim().max(60).optional(),
})
export type PasskeyVerifyRequest = z.infer<typeof PasskeyVerifyRequest>

/** Answer of both verify routes; the session cookie is set. */
export const SignedInResponse = z.object({ ok: z.literal(true), next: NextStep })
export type SignedInResponse = z.infer<typeof SignedInResponse>

/**
 * `POST /api/auth/magic/request`. Always `{ ok: true }` whether or not the account exists; an
 * unknown email gets a link that creates the account (with `name`). The link only works in the
 * browser that asked for it. `GET /api/auth/magic/verify?token=` redirects to `/` signed in, or to
 * `/login?error=link` when the link is invalid, used, expired or opened in another browser.
 */
export const MagicLinkRequest = z.object({
  email: z.email().max(254),
  name: z.string().trim().min(1).max(80).optional(),
  turnstileToken: z.string().max(4096).optional(),
})
export type MagicLinkRequest = z.infer<typeof MagicLinkRequest>

/** `GET /api/config`: public settings so the panel can adapt. */
export const PublicConfig = z.object({
  turnstileSiteKey: z.string(),
  billingConfigured: z.boolean(),
  emailLoginAvailable: z.boolean(),
  environment: z.enum(["production", "development"]),
  /** Boxes live at `<name>.<boxDomain>`. */
  boxDomain: z.string(),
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
