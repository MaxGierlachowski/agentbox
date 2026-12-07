// Email magic links: a random token, stored as its SHA-256, single use, 15 minutes. The answer to a
// request never says whether the address has an account.
import { createHmac } from "node:crypto"
import { loginTokens } from "@workspace/cloud-db"
import { and, count, eq, gt, gte, isNull, type SQL } from "drizzle-orm"
import { sha256, userByEmail } from "../api/session"
import type { Deps } from "../deps"
import { safeNext } from "../edge/login"
import { isDisposable, normalizeEmail } from "./email"

/**
 * The panel page the mail links to. It signs in only after a click (`auth.consumeLink`), so mail
 * scanners that open every link cannot use the token up.
 */
export const LINK_PATH = "/sign-in/confirm/"
export const LINK_TTL_MS = 15 * 60_000
const WINDOW_MS = 60 * 60_000
/** Links per address and per client IP within an hour. */
export const PER_EMAIL = 5
export const PER_IP = 20

export class AuthError extends Error {
  constructor(
    readonly code: "BAD_REQUEST" | "TOO_MANY_REQUESTS",
    message: string,
  ) {
    super(message)
  }
}

/** The client as the ALB saw it: it appends the peer address as the last X-Forwarded-For entry. */
export function clientIp(forwardedFor: string | undefined) {
  return forwardedFor?.split(",").at(-1)?.trim() || "unknown"
}

/** IPs are personal data: only a keyed hash is stored. */
function ipHash(d: Deps, ip: string) {
  const key = d.config.secrets.sessionSecret
  if (!key) throw new Error("SESSION_SECRET is not set")
  return createHmac("sha256", key).update(`ip:${ip}`).digest("hex")
}

async function recent(d: Deps, where: SQL) {
  const since = new Date(d.clock.now().getTime() - WINDOW_MS)
  const [r] = await d.db
    .select({ n: count() })
    .from(loginTokens)
    .where(and(where, gte(loginTokens.createdAt, since)))
  return r?.n ?? 0
}

export async function requestLink(d: Deps, email: string, ip: string, next?: string) {
  const address = normalizeEmail(email)
  if (isDisposable(address))
    throw new AuthError("BAD_REQUEST", "Please use a permanent email address.")
  const hashedIp = ipHash(d, ip)
  if ((await recent(d, eq(loginTokens.ipHash, hashedIp))) >= PER_IP)
    throw new AuthError("TOO_MANY_REQUESTS", "Too many sign-in links. Try again in an hour.")
  // Per address: quietly drop, so the answer is the same for every address.
  if ((await recent(d, eq(loginTokens.email, address))) >= PER_EMAIL) {
    d.log.warn("auth.link_throttled", { reason: "email" })
    return
  }
  const token = d.ids.secret()
  const now = d.clock.now()
  await d.db.insert(loginTokens).values({
    tokenHash: sha256(token),
    email: address,
    ipHash: hashedIp,
    expiresAt: new Date(now.getTime() + LINK_TTL_MS),
    createdAt: now,
  })
  const q = new URLSearchParams({ token })
  const back = safeNext(next)
  if (back && back !== "/") q.set("next", back)
  const url = `${d.config.appUrl}${LINK_PATH}?${q}`
  await d.mailer.send({
    to: address,
    subject: "Sign in to Agentbox",
    text: [
      "Open this link to sign in to Agentbox:",
      "",
      url,
      "",
      "The link works once and expires in 15 minutes.",
      "If you did not ask for it, you can ignore this mail.",
    ].join("\n"),
  })
  d.log.info("auth.link_sent")
}

/** Uses the token up and returns its user (created on first sign-in), or null. */
export async function consumeLink(d: Deps, token: string) {
  const now = d.clock.now()
  const [row] = await d.db
    .update(loginTokens)
    .set({ usedAt: now })
    .where(
      and(
        eq(loginTokens.tokenHash, sha256(token)),
        isNull(loginTokens.usedAt),
        gt(loginTokens.expiresAt, now),
      ),
    )
    .returning({ email: loginTokens.email })
  return row ? userByEmail(d, row.email) : null
}
