// Configuration from the environment, with the names infra/modules/control-plane and
// infra/modules/stack set. Secrets arrive from SSM; OpenTofu seeds them with "unset".
import type { BoxSize } from "@workspace/cloud-contract"
import { z } from "zod"

export const ROLES = ["api", "worker", "edge", "dev"] as const
export type Role = (typeof ROLES)[number]

const secret = z.preprocess(
  (v) => (v === "" || v === "unset" ? undefined : v),
  z.string().min(1).optional(),
)
const plain = z.preprocess((v) => (v === "" ? undefined : v), z.string().min(1).optional())

const Env = z.object({
  /** dev, test, staging, prod. Required: a forgotten variable must never mean development. */
  AGENTBOX_ENV: z.string().min(1),
  PORT: z.coerce.number().int().positive().default(8080),
  APP_URL: z.url().default("http://localhost:8080"),
  BOX_DOMAIN: z.string().min(1).default("box.localhost"),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),

  DATABASE_HOST: plain,
  DATABASE_PORT: z.coerce.number().int().positive().default(5432),
  DATABASE_NAME: z.string().default("agentbox"),
  DATABASE_USER: z.string().default("agentbox"),
  DATABASE_PASSWORD: secret,
  DATABASE_SSLMODE: z.enum(["disable", "prefer", "require", "verify-full"]).default("require"),
  /** Development only: PGlite data directory; in memory when unset. */
  PGLITE_DIR: plain,

  /** `local` (development only): this machine is the one box (provider/local.ts). */
  BOX_PROVIDER: z.enum(["hetzner", "fake", "local"]).optional(),
  HCLOUD_TOKEN: secret,
  HCLOUD_FIREWALL_ID: plain,
  HCLOUD_BOX_LABELS: z.string().default('{"agentbox-role":"box"}'),
  /** Server types for the standard size, first available wins. */
  HCLOUD_DEFAULT_SIZES: z.string().default("cx33,cpx32"),

  /** Release whose snapshot new boxes boot from (images table); unset: plain image + installer. */
  AGENTBOX_RELEASE: plain,
  AGENTBOX_INSTALL_URL: z.url().default("https://maxgierlachowski.github.io/agentbox/install.sh"),

  CLAIM_SIGNING_KEY: secret,
  EDGE_SIGNING_KEY: secret,
  EDGE_ENDPOINT_ID: plain,
  EDGE_IROH_KEY: secret,
  BOX_CALLBACK_SECRET: secret,
  SESSION_SECRET: secret,

  /** Sender of sign-in mails (SES verified identity); development prints mails instead. */
  MAIL_FROM: plain,
  /** GitHub OAuth app; sign-in with GitHub is off while unset. */
  GITHUB_CLIENT_ID: plain,
  GITHUB_CLIENT_SECRET: secret,
  STRIPE_SECRET_KEY: secret,
  STRIPE_WEBHOOK_SECRET: secret,
  /** Stripe price per box size (recurring, per box and month). */
  STRIPE_PRICE_STANDARD: plain,
  /** Boxes of trialing customers that may exist at once, across all customers (cloud.md §7). */
  TRIAL_BOX_CAP: z.coerce.number().int().nonnegative().default(50),
  /**
   * A trial box above either average for an hour is stopped (boxes/usage.ts). Hetzner's cpu
   * metric counts 100 per vCPU; both defaults are a first guess for the closed beta to calibrate.
   */
  TRIAL_CPU_LIMIT: z.coerce.number().positive().default(300),
  TRIAL_EGRESS_LIMIT_MBPS: z.coerce.number().positive().default(2.5),
  /** Operators (comma separated): the admin procedures answer only them. */
  ADMIN_EMAILS: z.string().default(""),
})

export type Config = ReturnType<typeof loadConfig>

export function loadConfig(env: Record<string, string | undefined> = process.env) {
  const parsed = Env.safeParse(env)
  if (!parsed.success) throw new Error(z.prettifyError(parsed.error).replaceAll("\n", " "))
  const e = parsed.data
  const dev = e.AGENTBOX_ENV === "dev" || e.AGENTBOX_ENV === "test"
  const labels = z.record(z.string(), z.string()).parse(JSON.parse(e.HCLOUD_BOX_LABELS))
  return {
    env: e.AGENTBOX_ENV,
    dev,
    port: e.PORT,
    appUrl: e.APP_URL.replace(/\/$/, ""),
    boxDomain: e.BOX_DOMAIN,
    logLevel: e.LOG_LEVEL,
    database: e.DATABASE_HOST ? postgresUrl(e) : dev ? { pglite: e.PGLITE_DIR } : null,
    provider: e.BOX_PROVIDER ?? (dev ? "fake" : "hetzner"),
    hcloud: {
      token: e.HCLOUD_TOKEN,
      firewallId: e.HCLOUD_FIREWALL_ID,
      labels,
      serverTypes: e.HCLOUD_DEFAULT_SIZES.split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    },
    release: e.AGENTBOX_RELEASE,
    installUrl: e.AGENTBOX_INSTALL_URL,
    edgeEndpointId: e.EDGE_ENDPOINT_ID,
    secrets: {
      claimSigningKey: e.CLAIM_SIGNING_KEY,
      edgeSigningKey: e.EDGE_SIGNING_KEY,
      edgeIrohKey: e.EDGE_IROH_KEY,
      boxCallbackSecret: e.BOX_CALLBACK_SECRET,
      sessionSecret: e.SESSION_SECRET,
      githubClientSecret: e.GITHUB_CLIENT_SECRET,
      stripeSecretKey: e.STRIPE_SECRET_KEY,
      stripeWebhookSecret: e.STRIPE_WEBHOOK_SECRET,
    },
    mailFrom: e.MAIL_FROM,
    githubClientId: e.GITHUB_CLIENT_ID,
    /** Stripe price id per box size. */
    prices: { standard: e.STRIPE_PRICE_STANDARD } as Record<BoxSize, string | undefined>,
    trialBoxCap: e.TRIAL_BOX_CAP,
    trialLimits: { cpu: e.TRIAL_CPU_LIMIT, egressBytesPerSecond: e.TRIAL_EGRESS_LIMIT_MBPS * 1e6 },
    adminEmails: e.ADMIN_EMAILS.split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  }
}

function postgresUrl(e: z.infer<typeof Env>) {
  const user = encodeURIComponent(e.DATABASE_USER)
  const pass = e.DATABASE_PASSWORD ? `:${encodeURIComponent(e.DATABASE_PASSWORD)}` : ""
  const db = encodeURIComponent(e.DATABASE_NAME)
  return `postgres://${user}${pass}@${e.DATABASE_HOST}:${e.DATABASE_PORT}/${db}?sslmode=${e.DATABASE_SSLMODE}`
}

/** What each role cannot start without (outside development, where main fills in throwaways). */
const NEEDS: Record<Exclude<Role, "dev">, (c: Config) => Record<string, unknown>> = {
  api: (c) => ({
    database: c.database,
    BOX_CALLBACK_SECRET: c.secrets.boxCallbackSecret,
    SESSION_SECRET: c.secrets.sessionSecret,
    MAIL_FROM: c.mailFrom,
    ...stripe(c),
    STRIPE_WEBHOOK_SECRET: c.secrets.stripeWebhookSecret,
  }),
  worker: (c) => ({
    database: c.database,
    CLAIM_SIGNING_KEY: c.secrets.claimSigningKey,
    EDGE_SIGNING_KEY: c.secrets.edgeSigningKey,
    EDGE_ENDPOINT_ID: c.edgeEndpointId,
    BOX_CALLBACK_SECRET: c.secrets.boxCallbackSecret,
    ...(c.provider === "hetzner" ? { HCLOUD_TOKEN: c.hcloud.token } : {}),
    // The worker keeps the subscription quantity in step with the boxes.
    ...stripe(c),
  }),
  edge: (c) => ({
    database: c.database,
    EDGE_SIGNING_KEY: c.secrets.edgeSigningKey,
    EDGE_IROH_KEY: c.secrets.edgeIrohKey,
  }),
}

const stripe = (c: Config) => ({
  STRIPE_SECRET_KEY: c.secrets.stripeSecretKey,
  STRIPE_PRICE_STANDARD: c.prices.standard,
})

/** In development the console mailer and the fake billing stand in for these. */
const FAKED_IN_DEV = ["MAIL_FROM", "STRIPE_SECRET_KEY"]

export function missingFor(role: Role, c: Config) {
  if (role === "dev") return []
  return Object.entries(NEEDS[role](c))
    .filter(([k, v]) => v == null && !(c.dev && FAKED_IN_DEV.includes(k)))
    .map(([k]) => (k === "database" ? "DATABASE_HOST" : k))
}
