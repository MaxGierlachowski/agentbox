import { sql } from "drizzle-orm"
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core"

/**
 * Agentbox Cloud schema (D1 / SQLite). Times are unix milliseconds. Tokens are stored only as
 * SHA-256 hex hashes. Keep `migrations/*.sql` in sync (a test compares both).
 */

const bool = (name: string) => integer(name, { mode: "boolean" }).notNull().default(false)
const time = (name: string) => integer(name)

export const users = sqliteTable(
  "users",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull().unique(),
    name: text("name").notNull(),
    emailVerified: bool("email_verified"),
    /** Logto user id (ID token `sub`); null for accounts not yet linked (ADR 0019). */
    logtoSub: text("logto_sub"),
    /** `createdAt` of the newest Logto webhook applied (ms). */
    logtoSyncedAt: time("logto_synced_at"),
    createdAt: time("created_at").notNull(),
    deletedAt: time("deleted_at"),
  },
  (t) => [uniqueIndex("users_logto_sub_idx").on(t.logtoSub)],
)

export const sessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    tokenHash: text("token_hash").notNull().unique(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    userAgent: text("user_agent").notNull().default(""),
    createdAt: time("created_at").notNull(),
    lastSeenAt: time("last_seen_at").notNull(),
    expiresAt: time("expires_at").notNull(),
    /** Customer id of the team this browser works in; null is the user's own. */
    teamId: text("team_id"),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
)

/**
 * OIDC sign in flows with Logto: 10 minutes, single use. Keyed by the hash of `state`, bound to
 * the browser by a cookie whose hash is `bindingHash`. Holds the PKCE verifier and the nonce.
 */
export const oidcFlows = sqliteTable("oidc_flows", {
  stateHash: text("state_hash").primaryKey(),
  bindingHash: text("binding_hash").notNull(),
  nonce: text("nonce").notNull(),
  codeVerifier: text("code_verifier").notNull(),
  mode: text("mode", { enum: ["signIn", "signUp"] }).notNull(),
  /** Same-origin path to land on after sign in. */
  nextPath: text("next_path"),
  createdAt: time("created_at").notNull(),
  expiresAt: time("expires_at").notNull(),
  usedAt: time("used_at"),
})

/** An app that waits for somebody to confirm its sign in on `/connect` (ADR 0026). */
export const browserSignIns = sqliteTable("browser_sign_ins", {
  id: text("id").primaryKey(),
  /** Four digits the app shows. */
  code: text("code").notNull(),
  /** SHA-256 of the secret only the app has. */
  challenge: text("challenge").notNull(),
  /** `NewDevice` as JSON. */
  device: text("device").notNull(),
  wrongCodes: integer("wrong_codes").notNull().default(0),
  /** Who confirmed it. */
  userId: text("user_id"),
  expiresAt: time("expires_at").notNull(),
})

/** Also a team: `userId` owns it, `teamMembers` holds everybody else. */
export const customers = sqliteTable("customers", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .unique()
    .references(() => users.id),
  stripeCustomerId: text("stripe_customer_id").unique(),
  trialUsed: bool("trial_used"),
  cardFingerprint: text("card_fingerprint"),
  abuseFlag: bool("abuse_flag"),
  createdAt: time("created_at").notNull(),
  teamName: text("team_name"),
})

export const teamMembers = sqliteTable(
  "team_members",
  {
    customerId: text("customer_id")
      .notNull()
      .references(() => customers.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    role: text("role", { enum: ["admin", "member"] }).notNull(),
    createdAt: time("created_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.customerId, t.userId] }),
    index("team_members_user_idx").on(t.userId),
  ],
)

/** Open invitations. They belong to an email address, so there is no secret link. */
export const teamInvites = sqliteTable(
  "team_invites",
  {
    id: text("id").primaryKey(),
    customerId: text("customer_id")
      .notNull()
      .references(() => customers.id),
    email: text("email").notNull(),
    role: text("role", { enum: ["admin", "member"] }).notNull(),
    invitedBy: text("invited_by")
      .notNull()
      .references(() => users.id),
    createdAt: time("created_at").notNull(),
    expiresAt: time("expires_at").notNull(),
  },
  (t) => [
    uniqueIndex("team_invites_email_idx").on(t.customerId, t.email),
    index("team_invites_address_idx").on(t.email),
  ],
)

/** A team's own box templates. */
export const templates = sqliteTable(
  "templates",
  {
    id: text("id").primaryKey(),
    customerId: text("customer_id")
      .notNull()
      .references(() => customers.id),
    /** TemplateInput as JSON. */
    content: text("content").notNull(),
    updatedAt: time("updated_at").notNull(),
  },
  (t) => [index("templates_customer_idx").on(t.customerId)],
)

/** One Stripe subscription per box (client_reference_id / metadata box_id). */
export const subscriptions = sqliteTable(
  "subscriptions",
  {
    id: text("id").primaryKey(),
    customerId: text("customer_id")
      .notNull()
      .references(() => customers.id),
    boxId: text("box_id"),
    status: text("status").notNull(),
    trialEnd: time("trial_end"),
    currentPeriodEnd: time("current_period_end"),
    cancelAtPeriodEnd: bool("cancel_at_period_end"),
    /** When the status last changed: drives the past_due grace period and canceled retention. */
    statusChangedAt: time("status_changed_at").notNull(),
    updatedAt: time("updated_at").notNull(),
    /** When the trial reminder was sent. */
    remindedAt: time("reminded_at"),
    /** What the next charge costs with a voucher. null: the normal price. */
    nextChargeCents: integer("next_charge_cents"),
  },
  (t) => [
    index("subscriptions_customer_idx").on(t.customerId),
    index("subscriptions_box_idx").on(t.boxId),
    uniqueIndex("subscriptions_live_box_idx")
      .on(t.boxId)
      .where(sql`status IN ('trialing', 'active', 'past_due')`),
  ],
)

export const boxes = sqliteTable(
  "boxes",
  {
    id: text("id").primaryKey(),
    customerId: text("customer_id")
      .notNull()
      .references(() => customers.id),
    orgId: text("org_id"),
    name: text("name").notNull(),
    location: text("location").notNull(),
    size: text("size").notNull(),
    /** Where its server lives (BackendId); null for older boxes without one: the default backend. */
    backend: text("backend"),
    state: text("state").notNull(),
    desiredState: text("desired_state").notNull(),
    providerServerId: text("provider_server_id"),
    image: text("image"),
    version: text("version"),
    endpointId: text("endpoint_id"),
    edgeTrusted: bool("edge_trusted"),
    setupClaimed: bool("setup_claimed"),
    aiConnected: bool("ai_connected"),
    onboardingComplete: bool("onboarding_complete"),
    healthy: bool("healthy"),
    /** The box reported that its setup runs in its app. */
    setupInApp: bool("setup_in_app"),
    /** The box reported that it mirrors the team and has rights per person. */
    membersInBox: bool("members_in_box"),
    callbackTokenHash: text("callback_token_hash"),
    /** The open Stripe Checkout, if any. */
    checkoutSessionId: text("checkout_session_id"),
    error: text("error"),
    /** Copy of the chosen template as JSON (Template), so later changes to it do not matter. */
    template: text("template"),
    /** Ids of the members who may use the box as JSON; null for the whole team. Admins always may; a new box starts with `[]`. */
    access: text("access"),
    createdAt: time("created_at").notNull(),
    updatedAt: time("updated_at").notNull(),
    stateChangedAt: time("state_changed_at").notNull(),
    readyAt: time("ready_at"),
    lastSeenAt: time("last_seen_at"),
    deletedAt: time("deleted_at"),
    /** Somebody pairs a new device with the box: until then the relay lets unknown ones in. */
    pairingUntil: time("pairing_until"),
  },
  (t) => [
    index("boxes_customer_idx").on(t.customerId),
    index("boxes_endpoint_idx").on(t.endpointId),
    uniqueIndex("boxes_name_live_idx").on(t.name).where(sql`deleted_at IS NULL`),
  ],
)

/** Devices of a box and the edge, by iroh endpoint id: the relay lets them in (apps/cloud-relay). */
export const relayEndpoints = sqliteTable(
  "relay_endpoints",
  {
    endpointId: text("endpoint_id").notNull(),
    boxId: text("box_id")
      .notNull()
      .references(() => boxes.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.endpointId, t.boxId] }),
    index("relay_endpoints_box_idx").on(t.boxId),
  ],
)

/** Who may order boxes on another backend than the default one. Set by hand, see apps/cloud/README.md. */
export const backendAccess = sqliteTable(
  "backend_access",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    backend: text("backend").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.backend] })],
)

/**
 * A box asks its owner to allow Google (src/google/routes.ts in apps/cloud): 10 minutes, collected
 * once. Holds the code Google sent back until the box fetches the tokens; never a token.
 */
export const googleRequests = sqliteTable("google_requests", {
  id: text("id").primaryKey(),
  boxId: text("box_id")
    .notNull()
    .references(() => boxes.id),
  service: text("service", { enum: ["gmail", "calendar", "drive"] }).notNull(),
  codeChallenge: text("code_challenge").notNull(),
  /** Set when the owner goes on to Google, together with the session they did that in. */
  stateHash: text("state_hash").unique(),
  sessionId: text("session_id"),
  code: text("code"),
  error: text("error"),
  createdAt: time("created_at").notNull(),
  expiresAt: time("expires_at").notNull(),
})

export const boxEvents = sqliteTable(
  "box_events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    boxId: text("box_id").notNull(),
    at: time("at").notNull(),
    kind: text("kind").notNull(),
    message: text("message").notNull(),
  },
  (t) => [index("box_events_box_idx").on(t.boxId, t.at)],
)

export const jobs = sqliteTable(
  "jobs",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull(),
    boxId: text("box_id").notNull(),
    payload: text("payload").notNull().default("{}"),
    runAt: time("run_at").notNull(),
    attempts: integer("attempts").notNull().default(0),
    lockedUntil: time("locked_until"),
    lastError: text("last_error"),
    createdAt: time("created_at").notNull(),
    doneAt: time("done_at"),
    /** "done" or "failed" once finished. */
    outcome: text("outcome"),
  },
  (t) => [
    index("jobs_due_idx").on(t.doneAt, t.runAt),
    index("jobs_box_idx").on(t.boxId),
    // At most one open job per box, even when two reconcilers overlap.
    uniqueIndex("jobs_open_box_idx").on(t.boxId).where(sql`done_at IS NULL`),
  ],
)

export const claimTokens = sqliteTable("claim_tokens", {
  jti: text("jti").primaryKey(),
  boxId: text("box_id").notNull(),
  userId: text("user_id").notNull(),
  createdAt: time("created_at").notNull(),
  expiresAt: time("expires_at").notNull(),
  usedAt: time("used_at"),
})

export const stripeEvents = sqliteTable("stripe_events", {
  id: text("id").primaryKey(),
  type: text("type").notNull(),
  processedAt: time("processed_at").notNull(),
})

export const rateLimits = sqliteTable("rate_limits", {
  key: text("key").primaryKey(),
  windowStart: time("window_start").notNull(),
  count: integer("count").notNull(),
})

export const auditLog = sqliteTable(
  "audit_log",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    at: time("at").notNull(),
    userId: text("user_id"),
    action: text("action").notNull(),
    target: text("target"),
    detail: text("detail"),
    /** Customer id: the admins of this team see the entry. */
    teamId: text("team_id"),
  },
  (t) => [index("audit_log_user_idx").on(t.userId), index("audit_log_team_idx").on(t.teamId, t.id)],
)

/** Small key/value store for operational state (last cron run, last janitor run). */
export const systemState = sqliteTable("system_state", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: time("updated_at").notNull(),
})

/** Servers of the FakeProvider, kept in D1 so they survive across Worker invocations. */
export const fakeServers = sqliteTable("fake_servers", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  labels: text("labels").notNull(),
  location: text("location").notNull(),
  serverType: text("server_type").notNull(),
  /** running or off; the boot phases derive from created_at. */
  power: text("power").notNull(),
  createdAt: time("created_at").notNull(),
  powerChangedAt: time("power_changed_at").notNull(),
})
