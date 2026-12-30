import { timingSafeEqual } from "node:crypto"
import { sha256 } from "@oslojs/crypto/sha2"
import { encodeBase32LowerCaseNoPadding, encodeHexLowerCase } from "@oslojs/encoding"
import type { Identity } from "@workspace/contract"
import { RIGHTS } from "@workspace/contract"
import type { Db } from "@workspace/infra/db"
import { schema } from "@workspace/infra/db"
import { and, eq, gt, isNull, lt, ne } from "drizzle-orm"
import { ClaimError, type CloudClaim } from "../cloud/claim"
import { cloudMode } from "../cloud/config"
import { EDGE_IDENTITY_HEADER, verifyEdgeIdentity } from "../cloud/edge"
import type { Config } from "../config"
import { People, type Person, type PersonRow } from "../members/people"
import { generateOtp, hashOtp } from "./otp"

/**
 * How a request reached the API:
 * - `direct`: straight to 127.0.0.1:7777 (CLI, health checks). Only the CLI token or a session
 *   cookie counts; edge headers are ignored.
 * - `local` | `lan` | `iroh`: through Caddy, proven by the shared proxy secret. Only on `iroh` is
 *   `X-Iroh-Remote-Id` trusted (Caddy strips it on the other listeners, and only iroh-gateway's
 *   uid may connect to Caddy's iroh listener).
 */
export type Via = "direct" | "local" | "lan" | "iroh"

export const SESSION_COOKIE = "agentbox_session"
const SESSION_TTL_MS = 12 * 60 * 60 * 1000
const REMEMBER_TTL_MS = 30 * 24 * 60 * 60 * 1000
export const OTP_TTL_MS = 60 * 60 * 1000
const LINK_TTL_MS = 5 * 60 * 1000

export function randomToken(bytes = 32) {
  return encodeBase32LowerCaseNoPadding(crypto.getRandomValues(new Uint8Array(bytes)))
}

export const hashToken = (token: string) =>
  encodeHexLowerCase(sha256(new TextEncoder().encode(token)))

export function safeEqual(a: string, b: string) {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

export interface RequestFacts {
  via: Via
  headers: Headers
  sessionToken: string | undefined
}

/** Reads the edge headers; falls back to `direct` unless the proxy secret matches. */
export function edgeVia(headers: Headers, proxySecret: string | null): Via {
  const secret = headers.get("x-agentbox-proxy-secret")
  if (!proxySecret || !secret || !safeEqual(secret, proxySecret)) return "direct"
  const via = headers.get("x-agentbox-via")
  return via === "lan" || via === "iroh" ? via : "local"
}

/** Who is asking, with everything the checks need. */
export interface Caller extends Identity {
  /** Null for Ace and other commands on the box. */
  who: Person | null
  /** The paired device it came from. */
  device: string | null
  /** Hash of the browser session. */
  session: string | null
}

/** Checked when nobody has the name, so that the answer takes as long as for a wrong password. */
let nobody: Promise<string> | null = null

export class Auth {
  readonly people: People

  constructor(
    private readonly db: Db,
    private readonly config: Config,
    private readonly cliToken: string,
  ) {
    this.people = new People(db)
  }

  owner() {
    const row = this.people.owner()
    if (!row) return null
    // Older versions took the start of the address for a name when the account had none.
    const guessed = row.authProvider === "cloud" && row.name === row.email.split("@")[0]
    return guessed ? { ...row, name: "" } : row
  }

  hasOwner() {
    return this.owner() !== null
  }

  private caller(
    row: PersonRow,
    from: Pick<Identity, "via"> & Partial<Pick<Caller, "device" | "session">>,
  ): Caller {
    this.people.seen(row)
    const who = this.people.person(row)
    const isOwner = row.role === "owner"
    return {
      login: row.email || row.username || row.id,
      name: row.name || null,
      ...{ device: null, session: null, ...from },
      // Older parts tell the owner from everybody else by these.
      member: isOwner ? null : (row.externalId ?? row.id),
      memberName: isOwner ? null : who.name,
      ...{ person: row.id, who },
    }
  }

  async resolve({ via, headers, sessionToken }: RequestFacts): Promise<Caller | null> {
    if (via === "direct") {
      const bearer = headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1]
      if (bearer && safeEqual(bearer, this.cliToken))
        return { login: "cli", name: null, via: "cli", who: null, device: null, session: null }
    }
    if (via === "iroh") {
      // Over iroh only the paired device counts, never a cookie.
      const device = this.deviceFor(headers.get("x-iroh-remote-id"))
      if (!device) return null
      if (device.kind === "edge") return this.fromEdge(headers)
      const row = this.people.inside(device.userId)
      return row && this.caller(row, { via: "device", device: device.id })
    }
    if (sessionToken) {
      const session = this.db
        .select()
        .from(schema.sessions)
        .where(
          and(
            eq(schema.sessions.id, hashToken(sessionToken)),
            gt(schema.sessions.expiresAt, new Date()),
          ),
        )
        .get()
      const row = session && this.people.inside(session.userId)
      if (row) {
        this.touch(session.id, session.expiresAt.getTime() - session.createdAt.getTime())
        return this.caller(row, { via: "session", session: session.id })
      }
    }
    return this.developer()
  }

  /** The edge serves many users: it counts only with a token for this box's owner that names who is asking. */
  private async fromEdge(headers: Headers): Promise<Caller | null> {
    const row = await this.edgePerson(headers)
    return row && !row.suspendedAt ? this.caller(row, { via: "session" }) : null
  }

  /** Whoever the edge brings, also when they are suspended here. */
  private async edgePerson(headers: Headers) {
    const { cloud } = this.config
    const owner = this.owner()
    if (!cloudMode(cloud) || owner?.authProvider !== "cloud") return null
    const user = await verifyEdgeIdentity(headers.get(EDGE_IDENTITY_HEADER), cloud)
    if (!user || owner.externalId !== user.sub) return null
    if (!user.member) return owner
    const { member: id, memberName: name, memberEmail: email, memberRole, openedAt } = user
    return this.people.fromEdge({ id, name, email, role: memberRole ?? "member" }, openedAt)
  }

  /** The edge asks for somebody who is suspended on the box. */
  async isSuspendedAtEdge(via: Via, headers: Headers) {
    if (via !== "iroh" || this.deviceFor(headers.get("x-iroh-remote-id"))?.kind !== "edge")
      return false
    return Boolean((await this.edgePerson(headers))?.suspendedAt)
  }

  private developer(): Caller | null {
    const login = this.config.devIdentity
    if (!login) return null
    const owner = this.owner()
    if (owner) return this.caller(owner, { via: "session" })
    const name = "Developer"
    const who = { id: "developer", name, role: "owner", rights: [...RIGHTS], projects: null }
    return {
      ...{ login, name, via: "session", device: null, session: null },
      who: { ...who, color: "gray" },
    }
  }

  deviceFor(irohId: string | null) {
    if (!irohId) return null
    const device = this.db
      .select()
      .from(schema.devices)
      .where(and(eq(schema.devices.irohId, irohId), isNull(schema.devices.revokedAt)))
      .get()
    if (!device) return null
    const now = new Date()
    // Coarse last-seen: at most one write per minute per device.
    if (!device.lastSeenAt || now.getTime() - device.lastSeenAt.getTime() > 60_000)
      this.db
        .update(schema.devices)
        .set({ lastSeenAt: now })
        .where(eq(schema.devices.id, device.id))
        .run()
    return device
  }

  // ---- one-time passwords -------------------------------------------------------------------

  /** Issues a new OTP; earlier unused ones of the same purpose stop working. */
  issueOtp(purpose: "claim" | "reset") {
    const otp = generateOtp()
    const now = new Date()
    this.db
      .update(schema.otps)
      .set({ usedAt: now })
      .where(and(eq(schema.otps.purpose, purpose), isNull(schema.otps.usedAt)))
      .run()
    const expiresAt = new Date(now.getTime() + OTP_TTL_MS)
    this.db
      .insert(schema.otps)
      .values({ id: crypto.randomUUID(), hash: hashOtp(otp), purpose, expiresAt })
      .run()
    return { otp, expiresAt }
  }

  /** Burns a matching OTP. Returns false if wrong, used or expired. */
  redeemOtp(otp: string, purpose: "claim" | "reset") {
    const now = new Date()
    const row = this.db
      .update(schema.otps)
      .set({ usedAt: now })
      .where(
        and(
          eq(schema.otps.hash, hashOtp(otp)),
          eq(schema.otps.purpose, purpose),
          isNull(schema.otps.usedAt),
          gt(schema.otps.expiresAt, now),
        ),
      )
      .returning()
      .get()
    return Boolean(row)
  }

  /** Checks an OTP without burning it (claim validates everything else first). */
  otpValid(otp: string, purpose: "claim" | "reset") {
    const row = this.db
      .select()
      .from(schema.otps)
      .where(
        and(
          eq(schema.otps.hash, hashOtp(otp)),
          eq(schema.otps.purpose, purpose),
          isNull(schema.otps.usedAt),
          gt(schema.otps.expiresAt, new Date()),
        ),
      )
      .get()
    return Boolean(row)
  }

  /** Deletes sessions, OTPs and login links that expired before `before`. */
  prune(before: Date) {
    this.db.delete(schema.sessions).where(lt(schema.sessions.expiresAt, before)).run()
    this.db.delete(schema.otps).where(lt(schema.otps.expiresAt, before)).run()
    this.db.delete(schema.loginLinks).where(lt(schema.loginLinks.expiresAt, before)).run()
  }

  // ---- owner --------------------------------------------------------------------------------

  /** `login`: a mail address or a username. */
  async createOwner(input: { name: string; login: string; password: string }) {
    if (this.hasOwner()) throw new Error("This box already has an owner")
    const login = input.login.toLowerCase()
    const names = login.includes("@") ? { email: login } : { username: login }
    const passwordHash = await this.hashPassword(input.password)
    return this.people.add({ ...names, name: input.name, passwordHash, role: "owner" }).id
  }

  /**
   * Creates the owner from a verified cloud claim token (ADR 0016). Re-running with the token
   * that claimed the box is a no-op; any other token is rejected, and a `jti` works only once.
   */
  claimCloud(claim: CloudClaim): "claimed" | "unchanged" {
    return this.db.transaction((tx) => {
      const used = tx
        .select()
        .from(schema.claimTokens)
        .where(eq(schema.claimTokens.jti, claim.jti))
        .get()
      const owner = tx.select().from(schema.users).where(eq(schema.users.role, "owner")).get()
      if (owner) {
        const same =
          used?.sub === claim.sub &&
          owner.authProvider === "cloud" &&
          owner.externalId === claim.sub
        if (same) return "unchanged"
        throw new ClaimError("This box is already claimed")
      }
      if (used) throw new ClaimError("This claim token was already used")
      const now = new Date()
      tx.insert(schema.claimTokens).values({ jti: claim.jti, sub: claim.sub, usedAt: now }).run()
      // No password: the owner signs in through the control plane (they may set one later).
      this.people.add({
        ...{ name: claim.name, email: claim.email.toLowerCase(), role: "owner" },
        ...{ authProvider: "cloud", externalId: claim.sub, createdAt: now },
      })
      return "claimed"
    })
  }

  /** True while a console-issued OTP of `purpose` is unused and unexpired (break glass). */
  hasPendingOtp(purpose: "claim" | "reset") {
    const row = this.db
      .select({ id: schema.otps.id })
      .from(schema.otps)
      .where(
        and(
          eq(schema.otps.purpose, purpose),
          isNull(schema.otps.usedAt),
          gt(schema.otps.expiresAt, new Date()),
        ),
      )
      .get()
    return Boolean(row)
  }

  hashPassword(password: string) {
    return Bun.password.hash(password, { algorithm: "argon2id" })
  }

  /** Takes as long for people who are not there or have no password. */
  async checkPassword(row: PersonRow | null, password: string) {
    nobody ??= this.hashPassword(randomToken())
    const isRight = await Bun.password.verify(password, row?.passwordHash || (await nobody))
    return isRight && Boolean(row?.passwordHash)
  }

  /** Who this is, or null. Without `login` (older pages) it is the owner. */
  async verifyLogin(login: string | undefined, password: string) {
    const row = login === undefined ? this.people.owner() : this.people.byLogin(login)
    const isRight = await this.checkPassword(row, password)
    return isRight && row ? this.people.inside(row.id) : null
  }

  /** Signs the person out everywhere but in the session `keep`. */
  async setPassword(id: string, password: string, keep: string | null = null) {
    this.people.set(id, { passwordHash: await this.hashPassword(password) })
    const { sessions } = schema
    this.db
      .delete(sessions)
      .where(and(eq(sessions.userId, id), keep ? ne(sessions.id, keep) : undefined))
      .run()
  }

  // ---- sessions -----------------------------------------------------------------------------

  createSession(userId: string, remember = false) {
    const token = randomToken()
    const now = new Date()
    const ttl = remember ? REMEMBER_TTL_MS : SESSION_TTL_MS
    this.db
      .insert(schema.sessions)
      .values({
        id: hashToken(token),
        ...{ login: "", userId },
        createdAt: now,
        expiresAt: new Date(now.getTime() + ttl),
      })
      .run()
    return { token, maxAgeSeconds: ttl / 1000 }
  }

  revokeSession(sessionToken: string) {
    this.db
      .delete(schema.sessions)
      .where(eq(schema.sessions.id, hashToken(sessionToken)))
      .run()
  }

  /** Sliding expiry, keeping the session's original length (12 h or 30 d). */
  private touch(id: string, ttl: number) {
    this.db
      .update(schema.sessions)
      .set({ expiresAt: new Date(Date.now() + Math.max(ttl, SESSION_TTL_MS)) })
      .where(eq(schema.sessions.id, id))
      .run()
  }

  /** One-time login link for the SSH-tunnel path (`agentbox login-link`). */
  createLoginLink(userId: string) {
    const token = randomToken()
    this.db
      .insert(schema.loginLinks)
      .values({
        ...{ id: hashToken(token), login: "", userId },
        expiresAt: new Date(Date.now() + LINK_TTL_MS),
      })
      .run()
    return token
  }

  redeemLoginLink(token: string) {
    const now = new Date()
    const link = this.db
      .update(schema.loginLinks)
      .set({ usedAt: now })
      .where(
        and(
          eq(schema.loginLinks.id, hashToken(token)),
          isNull(schema.loginLinks.usedAt),
          gt(schema.loginLinks.expiresAt, now),
        ),
      )
      .returning()
      .get()
    const person = link && this.people.inside(link.userId)
    return person ? this.createSession(person.id) : null
  }
}

/** Fixed-window limiter: `max` attempts per key per `windowMs`. Expired keys are swept. */
export class RateLimiter {
  private readonly hits = new Map<string, { count: number; since: number }>()
  private swept = 0
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Records an attempt; false when the key is over the limit. */
  attempt(key: string) {
    const now = this.now()
    if (now - this.swept > this.windowMs) {
      for (const [k, h] of this.hits) if (now - h.since > this.windowMs) this.hits.delete(k)
      this.swept = now
    }
    const h = this.hits.get(key)
    if (!h || now - h.since > this.windowMs) {
      this.hits.set(key, { count: 1, since: now })
      return true
    }
    h.count++
    return h.count <= this.max
  }

  /** The last attempt was fine and does not count. */
  giveBack(key: string) {
    const h = this.hits.get(key)
    if (h) h.count--
  }

  waitSeconds(key: string) {
    const since = this.hits.get(key)?.since ?? this.now()
    return Math.max(1, Math.ceil((since + this.windowMs - this.now()) / 1000))
  }

  /** Keys currently tracked. */
  get size() {
    return this.hits.size
  }
}
