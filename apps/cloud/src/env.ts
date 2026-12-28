import type { D1Database } from "@cloudflare/workers-types"
import { normalizeEmail } from "./lib/disposable"
import { HETZNER_API } from "./provider/hetzner"
import { BASE_IMAGE } from "./provider/types"

/** Worker bindings, vars (wrangler.jsonc) and secrets (`wrangler secret put`). Secrets are optional. */
export interface Env {
  DB: D1Database
  ASSETS?: { fetch(request: Request): Promise<Response> }
  APP_URL: string
  BOX_DOMAIN: string
  PROVIDER: "fake" | "hetzner"
  ENVIRONMENT: "production" | "development"
  /**
   * Logto tenant endpoint, e.g. `https://auth.example.com` or `https://<tenant>.logto.app`
   * (without `/oidc`). `mock` uses the built-in mock IdP, in development only.
   */
  LOGTO_ENDPOINT?: string
  /** App ID of the Logto "Traditional web" application. */
  LOGTO_APP_ID?: string
  /** Logto Account Center (or another profile page); defaults to `<LOGTO_ENDPOINT>/account`. */
  LOGTO_ACCOUNT_URL?: string
  LOGTO_APP_SECRET?: string
  /** Machine-to-machine app with the Management API access role (account deletion). */
  LOGTO_M2M_APP_ID?: string
  LOGTO_M2M_APP_SECRET?: string
  /** Management API resource; defaults to `https://<tenant>.logto.app/api` or `https://default.logto.app/api`. */
  LOGTO_MANAGEMENT_RESOURCE?: string
  /** Signing key of the Logto webhook (User.Deleted, User.Data.Updated). */
  LOGTO_WEBHOOK_SECRET?: string
  STRIPE_SECRET_KEY?: string
  STRIPE_WEBHOOK_SECRET?: string
  STRIPE_PRICE_STANDARD?: string
  /** "1": Stripe Tax adds VAT at checkout. Needs an active tax registration in the Stripe account. */
  STRIPE_TAX?: string
  /** Ed25519 private key as JWK JSON, signs claim tokens. */
  CLAIM_SIGNING_KEY?: string
  /** Public key of the edge (apps/cloud-edge prints it). Empty: boxes cannot be opened. */
  EDGE_PUBLIC_KEY?: string
  HCLOUD_TOKEN?: string
  /** Another server with the Hetzner API, e.g. apps/box-runner on staging. */
  HCLOUD_API_URL?: string
  /**
   * Image with agentbox preinstalled (`agentbox prepare-image`): a snapshot id at Hetzner, a template
   * id at the box runner. Empty: plain Ubuntu, and every box installs everything.
   */
  BOX_IMAGE?: string
  /** Emails to customers go through Resend; without the key and the sender none are sent. */
  RESEND_API_KEY?: string
  /** Sender, e.g. `Agentbox <no-reply@example.com>` (its domain verified in Resend). */
  MAIL_FROM?: string
  /** Comma separated: only these addresses may sign in (staging). Empty: everybody. */
  ALLOWED_EMAILS?: string
  /** "1" (staging): without ALLOWED_EMAILS nobody may sign in, instead of everybody. */
  INVITE_ONLY?: string
  /**
   * "1": one Claude sign in on the box also runs Ace. Staging only: Anthropic does not allow it for
   * customers without a written agreement (code.claude.com/docs/en/legal-and-compliance).
   */
  PLAN_FOR_ACE?: string
  /**
   * Agentbox's own app at Google, for Gmail, Calendar and Drive on the boxes. Both or none: without
   * them the boxes do not offer it. Staging only until Google has verified the app.
   */
  GOOGLE_CLIENT_ID?: string
  GOOGLE_CLIENT_SECRET?: string
  /** "1": the new journey (panel, order, build and introduction). Staging first; empty: as before. */
  JOURNEY?: string
}

export interface Config {
  appUrl: string
  /** Origin of the panel, the only origin allowed to make state-changing requests. */
  origin: string
  boxDomain: string
  provider: "fake" | "hetzner"
  dev: boolean
  /** `__Host-ab_session` in production; `ab_session` without Secure on http://localhost. */
  sessionCookie: string
  secureCookies: boolean
  stripe: { secretKey: string; webhookSecret: string; price: string; tax: boolean } | null
  logto: LogtoConfig | null
  claimSigningKey: string | null
  edgePublicKey: string | null
  hcloudToken: string | null
  boxImage: string
  hcloudApiUrl: string
  mail: { apiKey: string; from: string } | null
  /** null: everybody. */
  allowedEmails: string[] | null
  planForAce: boolean
  google: { clientId: string; clientSecret: string } | null
  journey: boolean
}

export interface LogtoConfig {
  /** Tenant endpoint without trailing slash, e.g. `https://auth.example.com`. */
  endpoint: string
  /** `<endpoint>/oidc`: the ID token issuer. */
  issuer: string
  appId: string
  appSecret: string
  /** Where `/api/auth/callback` is reachable: `<APP_URL>/api/auth/callback`. */
  redirectUri: string
  postLogoutRedirectUri: string
  /** Account Center with `redirect` back to the panel's account page. */
  accountUrl: string
  /** Management API access for account deletion and profile sync; null without an M2M app. */
  management: { appId: string; appSecret: string; resource: string } | null
  webhookSecret: string | null
  /** The development mock IdP (dev.ts) stands in for Logto. */
  mock: boolean
}

/** Path of the development mock IdP on the dev server (`LOGTO_ENDPOINT=mock`). */
export const MOCK_IDP_PATH = "/__mock-logto"

/** Logto Cloud tenants use `https://<tenant>.logto.app/api`, self-hosted Logto `https://default.logto.app/api`. */
export function defaultManagementResource(endpoint: string) {
  const host = new URL(endpoint).hostname
  return host.endsWith(".logto.app") ? `https://${host}/api` : "https://default.logto.app/api"
}

function withRedirect(url: string, redirect: string) {
  const u = new URL(url)
  if (!u.searchParams.has("redirect")) u.searchParams.set("redirect", redirect)
  return u.toString()
}

function loadLogto(env: Env, appUrl: string, dev: boolean): LogtoConfig | null {
  const raw = filled(env.LOGTO_ENDPOINT)
  const appId = filled(env.LOGTO_APP_ID)
  const appSecret = filled(env.LOGTO_APP_SECRET)
  if (!raw || !appId || !appSecret) return null
  // The mock IdP exists only on the dev server; in production "mock" means not configured.
  const mock = raw === "mock"
  if (mock && !dev) return null
  let endpoint: string
  try {
    const url = new URL(mock ? `${appUrl}${MOCK_IDP_PATH}` : raw)
    if (url.protocol !== "https:" && !dev) return null
    endpoint = `${url.origin}${url.pathname}`.replace(/\/+$/, "").replace(/\/oidc$/, "")
  } catch {
    return null
  }
  const m2mId = filled(env.LOGTO_M2M_APP_ID)
  const m2mSecret = filled(env.LOGTO_M2M_APP_SECRET)
  const accountPage = `${appUrl}/account`
  return {
    endpoint,
    issuer: `${endpoint}/oidc`,
    appId,
    appSecret,
    redirectUri: `${appUrl}/api/auth/callback`,
    postLogoutRedirectUri: `${appUrl}/login`,
    accountUrl: withRedirect(filled(env.LOGTO_ACCOUNT_URL) ?? `${endpoint}/account`, accountPage),
    management:
      m2mId && m2mSecret
        ? {
            appId: m2mId,
            appSecret: m2mSecret,
            resource: filled(env.LOGTO_MANAGEMENT_RESOURCE) ?? defaultManagementResource(endpoint),
          }
        : null,
    webhookSecret: filled(env.LOGTO_WEBHOOK_SECRET),
    mock,
  }
}

const filled = (v: string | undefined) => (v?.trim() ? v.trim() : null)

export function loadConfig(env: Env): Config {
  const url = new URL(env.APP_URL)
  const dev = env.ENVIRONMENT === "development"
  const stripeKey = filled(env.STRIPE_SECRET_KEY)
  const webhookSecret = filled(env.STRIPE_WEBHOOK_SECRET)
  const price = filled(env.STRIPE_PRICE_STANDARD)
  const mailKey = filled(env.RESEND_API_KEY)
  const mailFrom = filled(env.MAIL_FROM)
  const googleId = filled(env.GOOGLE_CLIENT_ID)
  const googleSecret = filled(env.GOOGLE_CLIENT_SECRET)
  return {
    appUrl: url.origin,
    origin: url.origin,
    boxDomain: env.BOX_DOMAIN,
    provider: env.PROVIDER === "hetzner" ? "hetzner" : "fake",
    dev,
    sessionCookie: dev ? "ab_session" : "__Host-ab_session",
    secureCookies: !dev,
    stripe:
      stripeKey && webhookSecret && price
        ? { secretKey: stripeKey, webhookSecret, price, tax: env.STRIPE_TAX === "1" }
        : null,
    logto: loadLogto(env, url.origin, dev),
    claimSigningKey: filled(env.CLAIM_SIGNING_KEY),
    edgePublicKey: filled(env.EDGE_PUBLIC_KEY),
    hcloudToken: filled(env.HCLOUD_TOKEN),
    boxImage: filled(env.BOX_IMAGE) ?? BASE_IMAGE,
    hcloudApiUrl: filled(env.HCLOUD_API_URL) ?? HETZNER_API,
    mail: mailKey && mailFrom ? { apiKey: mailKey, from: mailFrom } : null,
    allowedEmails:
      filled(env.ALLOWED_EMAILS)?.split(",").map(normalizeEmail) ??
      (env.INVITE_ONLY === "1" ? [] : null),
    planForAce: env.PLAN_FOR_ACE === "1",
    google: googleId && googleSecret ? { clientId: googleId, clientSecret: googleSecret } : null,
    journey: env.JOURNEY === "1",
  }
}
