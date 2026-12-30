import { sql } from "drizzle-orm"
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core"

export const runs = sqliteTable(
  "runs",
  {
    id: text("id").primaryKey(),
    workspace: text("workspace").notNull(),
    kind: text("kind", { enum: ["plan", "apply", "verify"] }).notNull(),
    title: text("title").notNull().default(""),
    status: text("status", {
      enum: ["pending", "running", "succeeded", "failed", "cancelled"],
    }).notNull(),
    actor: text("actor").notNull(),
    planHash: text("plan_hash"),
    startedAt: text("started_at").notNull(),
    finishedAt: text("finished_at"),
  },
  (t) => [index("runs_started_at_idx").on(t.startedAt)],
)

/** Append-only event log per run. `seq` is the SSE event id used to resume streams. */
export const runEvents = sqliteTable(
  "run_events",
  {
    runId: text("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    type: text("type").notNull(),
    payload: text("payload", { mode: "json" }).notNull(),
    at: text("at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.seq] })],
)

export const sessions = sqliteTable("sessions", {
  /** SHA-256 of the session token; the token itself only lives in the cookie. */
  id: text("id").primaryKey(),
  login: text("login").notNull(),
  userId: text("user_id"),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
})

/**
 * The team of the box (ADR 0025), with exactly one owner. Whoever was removed keeps their row, for the name on
 * what they did.
 */
export const users = sqliteTable(
  "users",
  {
    id: text("id").primaryKey(),
    /** Lower case; empty without one. */
    email: text("email").notNull(),
    username: text("username"),
    name: text("name").notNull(),
    /** argon2id hash; empty for people who have not set a password. */
    passwordHash: text("password_hash").notNull(),
    /** A fixed role or the id of an own one (`roles`). */
    role: text("role").notNull(),
    /** Rights for this person alone; null: those of the role. */
    rights: text("rights", { mode: "json" }).$type<string[]>(),
    /** Projects of agentbox-ui; null: all. */
    projects: text("projects", { mode: "json" }).$type<string[]>(),
    color: text("color").notNull().default("gray"),
    /** `local`: from this box. `cloud`: from the team of Agentbox Cloud (ADR 0016). */
    authProvider: text("auth_provider", { enum: ["local", "cloud"] })
      .notNull()
      .default("local"),
    /** Control-plane user id of cloud people. */
    externalId: text("external_id"),
    /** Cloud people: role or name were changed here, so the Cloud no longer sets them. */
    roleSetHere: integer("role_set_here", { mode: "boolean" }).notNull().default(false),
    nameSetHere: integer("name_set_here", { mode: "boolean" }).notNull().default(false),
    /** Cloud people: when they last came in through the edge. */
    openedAt: integer("opened_at", { mode: "timestamp_ms" }),
    orgId: text("org_id"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" }),
    suspendedAt: integer("suspended_at", { mode: "timestamp_ms" }),
    removedAt: integer("removed_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    uniqueIndex("users_email_unique").on(t.email).where(sql`email <> '' and removed_at is null`),
    uniqueIndex("users_username_unique").on(t.username).where(sql`removed_at is null`),
    uniqueIndex("users_external_id_unique").on(t.externalId),
  ],
)

/** Own roles; the fixed ones are in the contract. */
export const roles = sqliteTable("roles", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  rights: text("rights", { mode: "json" }).$type<string[]>().notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
})

export const invites = sqliteTable("invites", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email"),
  role: text("role").notNull(),
  projects: text("projects", { mode: "json" }).$type<string[]>(),
  invitedBy: text("invited_by").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  /** Used or taken back. */
  closedAt: integer("closed_at", { mode: "timestamp_ms" }),
})

/** Links to join or to set a new password. Ended ones stay a while, to say why they do not work. */
export const joinLinks = sqliteTable("join_links", {
  /** SHA-256 of the code. */
  id: text("id").primaryKey(),
  kind: text("kind", { enum: ["invite", "password", "box"] }).notNull(),
  /** The invitation, the person who gets a new password, or the connection with another box (`peers`). */
  target: text("target").notNull(),
  createdBy: text("created_by").notNull(),
  /** Endpoint id of the one-time key in the link; the gateway lets it in while the link works. */
  irohId: text("iroh_id").notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  ended: text("ended", { enum: ["used", "revoked", "renewed"] }),
})

/** Other boxes this one is connected with (ADR 0028). Our keys for them and access keys of relays are secrets. */
export const peers = sqliteTable("peers", {
  id: text("id").primaryKey(),
  /** What the other box calls itself; empty while nobody took the link. */
  name: text("name").notNull().default(""),
  /** The name given to it here. */
  label: text("label"),
  relation: text("relation", { enum: ["own", "team"] })
    .notNull()
    .default("team"),
  state: text("state", { enum: ["invited", "confirm", "waiting", "active", "ended"] }).notNull(),
  endpointId: text("endpoint_id"),
  relayUrl: text("relay_url"),
  /** The iroh id it calls with. The gateway lets it in. */
  inKey: text("in_key").unique(),
  /** Six digits people compare before anything flows. */
  code: text("code"),
  /** Who is in charge over there, by name. */
  person: text("person"),
  /** Who is in charge here, and who invited it or took its link. */
  contact: text("contact").notNull(),
  invitedBy: text("invited_by").notNull(),
  /** What it still has to hear from us, before any message. */
  tell: text("tell", { enum: ["ready", "hello", "end"] }),
  /** Nobody sees it any more; it only stays until the other box heard of the end. */
  isGone: integer("is_gone", { mode: "boolean" }).notNull().default(false),
  seenAt: integer("seen_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  endedAt: integer("ended_at", { mode: "timestamp_ms" }),
})

/** Messages on their way to another box, in order. */
export const peerOutbox = sqliteTable(
  "peer_outbox",
  {
    seq: integer("seq").primaryKey({ autoIncrement: true }),
    peer: text("peer").notNull(),
    id: text("id").notNull(),
    body: text("body", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    /** What the other box answered; stays until agentbox-ui knows it. */
    result: text("result", { mode: "json" }).$type<Record<string, unknown>>(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [uniqueIndex("peer_outbox_message").on(t.peer, t.id)],
)

/** Messages that came from another box, so that one sent twice counts once. */
export const peerSeen = sqliteTable(
  "peer_seen",
  {
    peer: text("peer").notNull(),
    id: text("id").notNull(),
    /** SHA-256 of the message. */
    hash: text("hash").notNull(),
    /** Why it was refused; null when it was taken. */
    refused: text("refused"),
    at: integer("at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.peer, t.id] })],
)

/** One-time passwords printed on the console: claiming the box, or resetting the owner password. */
export const otps = sqliteTable("otps", {
  id: text("id").primaryKey(),
  /** SHA-256 of the normalized words. */
  hash: text("hash").notNull(),
  purpose: text("purpose", { enum: ["claim", "reset"] }).notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  usedAt: integer("used_at", { mode: "timestamp_ms" }),
})

/** Cloud claim tokens this box accepted (`jti`), so a token works only once (ADR 0016). */
export const claimTokens = sqliteTable("claim_tokens", {
  jti: text("jti").primaryKey(),
  /** Control-plane user id the token was issued to. */
  sub: text("sub").notNull(),
  usedAt: integer("used_at", { mode: "timestamp_ms" }).notNull(),
})

/** Paired iroh clients (phones, laptops). Rendered into the gateway's allow list. */
export const devices = sqliteTable("devices", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  kind: text("kind", { enum: ["phone", "laptop", "other", "edge"] }).notNull(),
  irohId: text("iroh_id").notNull().unique(),
  /** Before the box had a team: the team member who paired it (control-plane user id). Now `userId`. */
  member: text("member"),
  memberName: text("member_name"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" }),
  /** When its person said that it is theirs; null for devices from before the team that were never asked. */
  confirmedAt: integer("confirmed_at", { mode: "timestamp_ms" }),
  revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
})

/** Open pairing windows: single-use code, stored hashed. */
export const pairings = sqliteTable("pairings", {
  id: text("id").primaryKey(),
  codeHash: text("code_hash").notNull(),
  kind: text("kind", { enum: ["phone", "laptop", "other"] }).notNull(),
  /** Who showed the code: the device becomes theirs. */
  userId: text("user_id"),
  member: text("member"),
  memberName: text("member_name"),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  usedAt: integer("used_at", { mode: "timestamp_ms" }),
})

/** Small JSON documents: onboarding state, settings, catalog cache entries. */
export const kv = sqliteTable("kv", {
  key: text("key").primaryKey(),
  value: text("value", { mode: "json" }).notNull(),
  updatedAt: text("updated_at").notNull(),
})

/** One-time login links for browser access through an SSH tunnel. */
export const loginLinks = sqliteTable("login_links", {
  id: text("id").primaryKey(),
  login: text("login").notNull(),
  userId: text("user_id"),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  usedAt: integer("used_at", { mode: "timestamp_ms" }),
})

/** Provider state (fingerprints, outputs) scoped by workspace and provider. */
export const providerState = sqliteTable(
  "provider_state",
  {
    workspace: text("workspace").notNull(),
    provider: text("provider").notNull(),
    key: text("key").notNull(),
    value: text("value", { mode: "json" }).notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspace, t.provider, t.key] })],
)

/** Who changed what on the box. Never contents, values or secrets. */
export const auditLog = sqliteTable(
  "audit_log",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    at: text("at").notNull(),
    /** `person`, `ace` or `system`. */
    actor: text("actor").notNull(),
    userId: text("user_id"),
    action: text("action").notNull(),
    /** What it was done to, as a name. */
    target: text("target"),
    detail: text("detail", { mode: "json" }),
  },
  (t) => [index("audit_log_at_idx").on(t.at)],
)
