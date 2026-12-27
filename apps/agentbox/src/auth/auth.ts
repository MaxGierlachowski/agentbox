import { timingSafeEqual } from "node:crypto"
import { sha256 } from "@oslojs/crypto/sha2"
import { encodeBase32LowerCaseNoPadding, encodeHexLowerCase } from "@oslojs/encoding"
import type { Identity } from "@workspace/contract"
import type { Db } from "@workspace/infra/db"
import { schema } from "@workspace/infra/db"
import { and, eq, gt, isNull, lt } from "drizzle-orm"
import { ClaimError, type CloudClaim } from "../cloud/claim"
import { cloudMode } from "../cloud/config"
import { EDGE_IDENTITY_HEADER, verifyEdgeIdentity } from "../cloud/edge"
import type { Config } from "../config"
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

export class Auth {
  constructor(
    private readonly db: Db,
    private readonly config: Config,
    private readonly cliToken: string,
  ) {}

  owner() {
    const row = this.db.select().from(schema.users).where(eq(schema.users.role, "owner")).get()
    if (!row) return null
    // Older versions took the start of the address for a name when the account had none.
    const guessed = row.authProvider === "cloud" && row.name === row.email.split("@")[0]
    return guessed ? { ...row, name: "" } : row
  }

  hasOwner() {
    return this.owner() !== null
  }

  async resolve({ via, headers, sessionToken }: RequestFacts): Promise<Identity | null> {
    if (via === "direct") {
      const bearer = headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1]
      if (bearer && safeEqual(bearer, this.cliToken))
        return { login: "cli", name: null, via: "cli" }
    }
    if (via === "iroh") {
      // Over iroh only the paired device counts, never a cookie.
      const device = this.deviceFor(headers.get("x-iroh-remote-id"))
      if (!device) return null
      const owner = this.owner()
      if (!owner) return null
      const { member, memberName } = device
      if (device.kind !== "edge")
        return { login: owner.email, name: owner.name || null, via: "device", member, memberName }
      // The edge serves many users: it counts only with a token that names this box's owner.
      const { cloud } = this.config
      if (!cloudMode(cloud)) return null
      const user = await verifyEdgeIdentity(headers.get(EDGE_IDENTITY_HEADER), cloud)
      if (owner.authProvider !== "cloud" || !user || owner.externalId !== user.sub) return null
      return {
        login: owner.email,
        name: owner.name || null,
        via: "session",
        member: user.member,
        memberName: user.memberName,
      }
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
      if (session) {
        this.touch(session.id, session.expiresAt.getTime() - session.createdAt.getTime())
        const owner = this.owner()
        return { login: session.login, name: owner?.name || null, via: "session" }
      }
    }
    if (this.config.devIdentity)
      return { login: this.config.devIdentity, name: "Developer", via: "session" }
    return null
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

  async createOwner(input: { name: string; email: string; password: string }) {
    if (this.hasOwner()) throw new Error("This box already has an owner")
    const passwordHash = await Bun.password.hash(input.password, { algorithm: "argon2id" })
    const id = crypto.randomUUID()
    this.db
      .insert(schema.users)
      .values({
        id,
        name: input.name,
        email: input.email.toLowerCase(),
        passwordHash,
        role: "owner",
        createdAt: new Date(),
      })
      .run()
    return id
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
      tx.insert(schema.users)
        .values({
          id: crypto.randomUUID(),
          name: claim.name,
          email: claim.email,
          // No password: the owner signs in through the control plane (they may set one later).
          passwordHash: "",
          role: "owner",
          authProvider: "cloud",
          externalId: claim.sub,
          createdAt: now,
        })
        .run()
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

  hasPassword() {
    return Boolean(this.owner()?.passwordHash)
  }

  async verifyPassword(password: string) {
    const owner = this.owner()
    // A cloud owner without a password cannot sign in with one.
    if (!owner?.passwordHash) return false
    return Bun.password.verify(password, owner.passwordHash)
  }

  async setPassword(password: string) {
    const owner = this.owner()
    if (!owner) throw new Error("No owner yet")
    const passwordHash = await Bun.password.hash(password, { algorithm: "argon2id" })
    this.db.update(schema.users).set({ passwordHash }).where(eq(schema.users.id, owner.id)).run()
    // A new password signs out every other session.
    this.db.delete(schema.sessions).run()
  }

  // ---- sessions -----------------------------------------------------------------------------

  createSession(login: string, remember = false) {
    const token = randomToken()
    const now = new Date()
    const ttl = remember ? REMEMBER_TTL_MS : SESSION_TTL_MS
    this.db
      .insert(schema.sessions)
      .values({
        id: hashToken(token),
        login,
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
  createLoginLink(login: string) {
    const token = randomToken()
    this.db
      .insert(schema.loginLinks)
      .values({ id: hashToken(token), login, expiresAt: new Date(Date.now() + LINK_TTL_MS) })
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
    return link ? this.createSession(link.login) : null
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

  /** Keys currently tracked. */
  get size() {
    return this.hits.size
  }
}
