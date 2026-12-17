import type { Context, MiddlewareHandler } from "hono"
import type { Ctx } from "../ctx"
import type { Env } from "../env"

export type HonoEnv = { Bindings: Env; Variables: { ctx: Ctx } }

/** The client address as Cloudflare reports it; "unknown" locally. */
export const clientIp = (c: Context) => c.req.header("cf-connecting-ip") ?? "unknown"

/** Routes that authenticate by signature or bearer token instead of the browser origin. */
const ORIGIN_EXEMPT = ["/api/stripe/webhook", "/api/box/callback"]

/** CSRF: every state-changing /api request must come from the panel's own origin. */
export const originCheck: MiddlewareHandler<HonoEnv> = async (c, next) => {
  const method = c.req.method
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return next()
  if (ORIGIN_EXEMPT.includes(c.req.path)) return next()
  if (c.req.header("origin") !== c.get("ctx").cfg.origin)
    return c.json({ error: "Cross-origin request rejected." }, 403)
  return next()
}

/** Security headers for every API response (cloud-saas.md §6.6). */
export const apiHeaders: MiddlewareHandler<HonoEnv> = async (c, next) => {
  await next()
  const h = c.res.headers
  h.set("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload")
  h.set("X-Content-Type-Options", "nosniff")
  h.set("Referrer-Policy", "strict-origin-when-cross-origin")
  h.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
  h.set("X-Frame-Options", "DENY")
  h.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()")
  h.set("Cross-Origin-Opener-Policy", "same-origin")
  if (!h.has("Cache-Control")) h.set("Cache-Control", "no-store")
}
