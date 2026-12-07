// The edge login hop (cloud-build.md §2): the api mints a one-time code for a box its signed-in
// user owns, the edge redeems it on the box's own host and keeps a cookie for that host only.
import { createHash, createHmac, timingSafeEqual } from "node:crypto"
import { type Db, edgeCodes } from "@workspace/cloud-db"
import { and, eq, gt, lt } from "drizzle-orm"

export const AUTHORIZE_PATH = "/api/edge/authorize"
/** Reserved on every box host: never forwarded to the box. */
export const EDGE_PREFIX = "/__edge/"
export const EDGE_CALLBACK_PATH = `${EDGE_PREFIX}callback`
export const CODE_SECONDS = 60
/** `__Host-`: Secure, Path=/, no Domain, so no other host (another box) can set or read it. */
export const EDGE_COOKIE = "__Host-agentbox_edge"
export const EDGE_COOKIE_SECONDS = 8 * 3600
/** Box slugs are DNS labels (`runtime.ts`). */
export const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex")

/** Stores the hash of `code` for 60 s; expired codes of earlier hops are cleared on the way. */
export async function mintCode(db: Db, now: Date, code: string, boxId: string, userId: string) {
  await db.delete(edgeCodes).where(lt(edgeCodes.expiresAt, now))
  await db.insert(edgeCodes).values({
    codeHash: sha256(code),
    boxId,
    userId,
    expiresAt: new Date(now.getTime() + CODE_SECONDS * 1000),
    createdAt: now,
  })
}

/** Deletes and returns the code's row: a code works once, and only within its 60 s. */
export async function redeemCode(db: Db, now: Date, code: string) {
  const [row] = await db
    .delete(edgeCodes)
    .where(and(eq(edgeCodes.codeHash, sha256(code)), gt(edgeCodes.expiresAt, now)))
    .returning()
  return row ?? null
}

/** A path on the same origin, or null (absolute or scheme-relative URLs, backslashes, controls). */
export function safeNext(next: string | null | undefined) {
  if (!next) return "/"
  // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting them is the point
  if (!next.startsWith("/") || next.startsWith("//") || /[\\\u0000-\u001f\u007f]/.test(next))
    return null
  const base = "https://edge.invalid"
  const url = new URL(next, base)
  return url.origin === base ? `${url.pathname}${url.search}${url.hash}` : null
}

/** The edge cookie: `<payload>.<hmac>`, stateless; ownership is checked again on every request. */
export interface EdgeSession {
  box: string
  user: string
  /** Expiry, seconds since the epoch. */
  exp: number
}

// Its own key, derived from the edge signing key, so a cookie can never pass for an identity token.
const cookieKey = (signingKey: string) =>
  createHash("sha256").update(`agentbox edge cookie v1\0${signingKey}`).digest()
const mac = (body: string, signingKey: string) =>
  createHmac("sha256", cookieKey(signingKey)).update(body).digest("base64url")

export function sealSession(s: EdgeSession, signingKey: string) {
  const body = Buffer.from(JSON.stringify(s)).toString("base64url")
  return `${body}.${mac(body, signingKey)}`
}

export function openSession(value: string | undefined, signingKey: string, nowSeconds: number) {
  const [body, sig] = value?.split(".") ?? []
  if (!body || !sig) return null
  const want = Buffer.from(mac(body, signingKey))
  const got = Buffer.from(sig)
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null
  try {
    const s = JSON.parse(Buffer.from(body, "base64url").toString()) as EdgeSession
    return typeof s.box === "string" && typeof s.user === "string" && s.exp > nowSeconds ? s : null
  } catch {
    return null
  }
}

export const sessionCookie = (value: string, maxAge = EDGE_COOKIE_SECONDS) =>
  `${EDGE_COOKIE}=${value}; Path=/; Max-Age=${maxAge}; Secure; HttpOnly; SameSite=Lax`

/** One cookie's value from a Cookie header. */
export function cookieValue(header: string | null, name: string) {
  for (const part of header?.split(";") ?? []) {
    const i = part.indexOf("=")
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim()
  }
  return undefined
}
