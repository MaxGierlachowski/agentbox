// The control plane's Postgres schema (docs/plan/cloud.md §5). Ids are prefixed text made by the
// app's id generator; times are timestamptz written from the app's clock, never from now().
import { sql } from "drizzle-orm"
import {
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"

const at = (name: string) => timestamp(name, { withTimezone: true, mode: "date" })
const created = () => at("created_at").notNull()

export const BOX_STATES = [
  "requested",
  "provisioning",
  "booting",
  "converging",
  "ready",
  "stopped",
  "failed",
  "destroying",
  "deleted",
] as const
export type BoxState = (typeof BOX_STATES)[number]

export const DESIRED_STATES = ["running", "stopped", "deleted"] as const
export type DesiredState = (typeof DESIRED_STATES)[number]

export const SUBSCRIPTION_STATUSES = [
  "trialing",
  "active",
  "past_due",
  "suspended",
  "canceled",
] as const
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number]

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name"),
  githubId: text("github_id").unique(),
  createdAt: created(),
})

/** `id` is the SHA-256 of the cookie value; the value itself is never stored. */
export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: at("expires_at").notNull(),
    createdAt: created(),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
)

/** Magic links: hashed, single use, short lived. `ip_hash` (keyed hash) feeds the rate limit. */
export const loginTokens = pgTable(
  "login_tokens",
  {
    tokenHash: text("token_hash").primaryKey(),
    email: text("email").notNull(),
    ipHash: text("ip_hash"),
    expiresAt: at("expires_at").notNull(),
    usedAt: at("used_at"),
    createdAt: created(),
  },
  (t) => [
    index("login_tokens_email_idx").on(t.email, t.createdAt),
    index("login_tokens_ip_idx").on(t.ipHash, t.createdAt),
  ],
)

export const customers = pgTable("customers", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .unique()
    .references(() => users.id),
  stripeCustomerId: text("stripe_customer_id").unique(),
  trialUsed: boolean("trial_used").notNull().default(false),
  cardFingerprint: text("card_fingerprint"),
  abuseFlag: boolean("abuse_flag").notNull().default(false),
  createdAt: created(),
})

/**
 * One row per Stripe subscription. `status` is ours (cloud.md §4), derived from `stripe_status`:
 * past_due turns suspended after the grace period. `past_due_since` starts that grace period,
 * `inactive_since` (suspended or canceled) the 30 days after which boxes are deleted.
 */
export const subscriptions = pgTable(
  "subscriptions",
  {
    id: text("id").primaryKey(),
    customerId: text("customer_id")
      .notNull()
      .references(() => customers.id),
    stripeSubscriptionId: text("stripe_subscription_id").notNull().unique(),
    status: text("status", { enum: SUBSCRIPTION_STATUSES }).notNull(),
    stripeStatus: text("stripe_status"),
    trialEnd: at("trial_end"),
    currentPeriodEnd: at("current_period_end"),
    pastDueSince: at("past_due_since"),
    inactiveSince: at("inactive_since"),
    createdAt: created(),
    updatedAt: at("updated_at").notNull(),
  },
  (t) => [index("subscriptions_customer_idx").on(t.customerId)],
)

/**
 * One trial per card fingerprint, email and GitHub account (cloud.md §7). `key` is the SHA-256 of
 * `card:<fingerprint>`, `email:<normalised address>` or `github:<id>`; rows outlive accounts.
 */
export const trialClaims = pgTable("trial_claims", {
  key: text("key").primaryKey(),
  customerId: text("customer_id").notNull(),
  createdAt: created(),
})

export const boxes = pgTable(
  "boxes",
  {
    id: text("id").primaryKey(),
    customerId: text("customer_id")
      .notNull()
      .references(() => customers.id),
    /** Organisations come later (#25, #26). */
    orgId: text("org_id"),
    name: text("name").notNull(),
    /** `<slug>.box.<domain>`; random, so it reveals nothing about the name. */
    slug: text("slug").notNull().unique(),
    size: text("size").notNull(),
    location: text("location").notNull(),
    state: text("state", { enum: BOX_STATES }).notNull(),
    desiredState: text("desired_state", { enum: DESIRED_STATES }).notNull(),
    stateChangedAt: at("state_changed_at").notNull(),
    /** Provisioning attempts that ended in `failed`; three and the box is given up. */
    failures: integer("failures").notNull().default(0),
    lastError: text("last_error"),
    serverId: text("server_id"),
    image: text("image"),
    agentboxVersion: text("agentbox_version"),
    endpointId: text("endpoint_id"),
    healthy: boolean("healthy"),
    onboardingComplete: boolean("onboarding_complete").notNull().default(false),
    lastSeenAt: at("last_seen_at"),
    createdAt: created(),
    deletedAt: at("deleted_at"),
  },
  (t) => [index("boxes_customer_idx").on(t.customerId), index("boxes_state_idx").on(t.state)],
)

/** Audit and support timeline of a box. */
export const boxEvents = pgTable(
  "box_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    boxId: text("box_id")
      .notNull()
      .references(() => boxes.id),
    at: at("at").notNull(),
    kind: text("kind").notNull(),
    fromState: text("from_state"),
    toState: text("to_state"),
    message: text("message"),
  },
  (t) => [index("box_events_box_idx").on(t.boxId, t.id)],
)

/**
 * Work for the worker. One row per `key` (`reconcile:<box id>`, `janitor`): enqueueing again
 * bumps `generation`, so a request that arrives while the job runs is never lost.
 */
export const jobs = pgTable(
  "jobs",
  {
    id: text("id").primaryKey(),
    key: text("key").notNull().unique(),
    kind: text("kind").notNull(),
    boxId: text("box_id").references(() => boxes.id),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    runAt: at("run_at").notNull(),
    generation: integer("generation").notNull().default(0),
    attempts: integer("attempts").notNull().default(0),
    lockedBy: text("locked_by"),
    lockedUntil: at("locked_until"),
    lastError: text("last_error"),
    doneAt: at("done_at"),
    createdAt: created(),
  },
  (t) => [index("jobs_due_idx").on(t.runAt).where(sql`${t.doneAt} is null`)],
)

/** Release snapshots per Hetzner location; without one a box installs from the plain image. */
export const images = pgTable(
  "images",
  {
    id: text("id").primaryKey(),
    release: text("release").notNull(),
    location: text("location").notNull(),
    snapshotId: text("snapshot_id").notNull(),
    createdAt: created(),
  },
  (t) => [uniqueIndex("images_release_location_idx").on(t.release, t.location)],
)

export const claimTokens = pgTable("claim_tokens", {
  jti: text("jti").primaryKey(),
  boxId: text("box_id")
    .notNull()
    .references(() => boxes.id),
  expiresAt: at("expires_at").notNull(),
  usedAt: at("used_at"),
  createdAt: created(),
})

/**
 * Edge login hop (`/api/edge/authorize` → `<slug>.box.<domain>/__edge/callback`): hashed, 60 s,
 * bound to one box and one user. Redeeming deletes the row, so a code works once.
 */
export const edgeCodes = pgTable("edge_codes", {
  codeHash: text("code_hash").primaryKey(),
  boxId: text("box_id")
    .notNull()
    .references(() => boxes.id),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  expiresAt: at("expires_at").notNull(),
  createdAt: created(),
})

/** Stripe webhook idempotency. */
export const stripeEvents = pgTable("stripe_events", {
  id: text("id").primaryKey(),
  type: text("type").notNull(),
  processedAt: at("processed_at"),
  createdAt: created(),
})
