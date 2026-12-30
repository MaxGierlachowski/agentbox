import { networkOf } from "@workspace/cloud-contract"
import type { Context, MiddlewareHandler } from "hono"
import type { Ctx } from "../ctx"
import type { Env } from "../env"

export type HonoEnv = { Bindings: Env; Variables: { ctx: Ctx } }

/** The client address as Cloudflare reports it, for limits; "unknown" locally. */
export const clientIp = (c: Context) => networkOf(c.req.header("cf-connecting-ip") ?? "unknown")

/** Routes that authenticate by signature or bearer token instead of the browser origin. */
const ORIGIN_EXEMPT = [
  "/api/stripe/webhook",
  "/api/logto/webhook",
  "/api/box/callback",
  "/api/box/google/start",
  "/api/box/google/token",
  "/api/box/google/refresh",
  // The apps sign in from any origin, with a password and without cookies.
  "/api/signin",
  "/api/signin/start",
  "/api/signin/finish",
]

/**
 * CSRF: every /api request except GET and HEAD must come from the panel's own origin. OPTIONS is
 * not exempt: only the sign in of the apps has CORS, and an OPTIONS request would otherwise reach the procedures.
 */
export const originCheck: MiddlewareHandler<HonoEnv> = async (c, next) => {
  const method = c.req.method
  if (method === "GET" || method === "HEAD") return next()
  if (ORIGIN_EXEMPT.includes(c.req.path)) return next()
  if (c.req.header("origin") !== c.get("ctx").cfg.origin)
    return c.json({ error: "Cross-origin request rejected." }, 403)
  return next()
}

/** Headers every response carries, API or panel (cloud-saas.md §6.6). */
export function setBaseHeaders(h: Headers) {
  h.set("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload")
  h.set("X-Content-Type-Options", "nosniff")
  h.set("Referrer-Policy", "strict-origin-when-cross-origin")
  h.set("X-Frame-Options", "DENY")
  h.set(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()",
  )
  h.set("Cross-Origin-Opener-Policy", "same-origin")
}

/** Security headers for every API response. */
export const apiHeaders: MiddlewareHandler<HonoEnv> = async (c, next) => {
  await next()
  const h = c.res.headers
  setBaseHeaders(h)
  if (!h.has("Content-Security-Policy"))
    h.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
  if (!h.has("Cache-Control")) h.set("Cache-Control", "no-store")
}

/**
 * CSP for panel HTML the Worker serves itself (the 404 page). Pages served straight from the
 * assets get a per-page policy with script hashes from `_headers`; this fallback allows no
 * inline script, so such a page renders as static HTML without hydration.
 */
export const FALLBACK_PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "connect-src 'self'",
  "img-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ")
