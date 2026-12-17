import type { D1Database } from "@cloudflare/workers-types"

/** Worker bindings, vars (wrangler.jsonc) and secrets (`wrangler secret put`). Secrets are optional. */
export interface Env {
  DB: D1Database
  ASSETS?: { fetch(request: Request): Promise<Response> }
  APP_URL: string
  BOX_DOMAIN: string
  PROVIDER: "fake" | "hetzner"
  ENVIRONMENT: "production" | "development"
  TURNSTILE_SITE_KEY?: string
  STRIPE_SECRET_KEY?: string
  STRIPE_WEBHOOK_SECRET?: string
  STRIPE_PRICE_STANDARD?: string
  RESEND_API_KEY?: string
  MAIL_FROM?: string
  TURNSTILE_SECRET?: string
  /** Ed25519 private key as JWK JSON, signs claim tokens. */
  CLAIM_SIGNING_KEY?: string
  HCLOUD_TOKEN?: string
}

export interface Config {
  appUrl: string
  /** Origin of the panel, the only origin allowed to make state-changing requests. */
  origin: string
  /** WebAuthn relying party id: the panel host name. */
  rpId: string
  boxDomain: string
  provider: "fake" | "hetzner"
  dev: boolean
  /** `__Host-ab_session` in production; `ab_session` without Secure on http://localhost. */
  sessionCookie: string
  secureCookies: boolean
  stripe: { secretKey: string; webhookSecret: string; price: string } | null
  mail: { apiKey: string; from: string } | null
  turnstile: { secret: string } | null
  turnstileSiteKey: string
  claimSigningKey: string | null
  hcloudToken: string | null
}

const filled = (v: string | undefined) => (v?.trim() ? v.trim() : null)

export function loadConfig(env: Env): Config {
  const url = new URL(env.APP_URL)
  const dev = env.ENVIRONMENT === "development"
  const stripeKey = filled(env.STRIPE_SECRET_KEY)
  const webhookSecret = filled(env.STRIPE_WEBHOOK_SECRET)
  const price = filled(env.STRIPE_PRICE_STANDARD)
  const resend = filled(env.RESEND_API_KEY)
  const mailFrom = filled(env.MAIL_FROM)
  const turnstile = filled(env.TURNSTILE_SECRET)
  return {
    appUrl: url.origin,
    origin: url.origin,
    rpId: url.hostname,
    boxDomain: env.BOX_DOMAIN,
    provider: env.PROVIDER === "hetzner" ? "hetzner" : "fake",
    dev,
    sessionCookie: dev ? "ab_session" : "__Host-ab_session",
    secureCookies: !dev,
    stripe:
      stripeKey && webhookSecret && price ? { secretKey: stripeKey, webhookSecret, price } : null,
    mail: resend && mailFrom ? { apiKey: resend, from: mailFrom } : null,
    turnstile: turnstile ? { secret: turnstile } : null,
    turnstileSiteKey: env.TURNSTILE_SITE_KEY ?? "",
    claimSigningKey: filled(env.CLAIM_SIGNING_KEY),
    hcloudToken: filled(env.HCLOUD_TOKEN),
  }
}
