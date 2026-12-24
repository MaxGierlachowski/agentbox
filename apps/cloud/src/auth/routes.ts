import { type AuthErrorCode, type LogoutResponse, SignInQuery } from "@workspace/cloud-contract"
import { oidcFlows } from "@workspace/cloud-db"
import { and, eq, gt, isNull } from "drizzle-orm"
import { type Context, Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { deleteCookie, getCookie, setCookie } from "hono/cookie"
import type { Ctx } from "../ctx"
import { sha256Hex } from "../lib/crypto"
import { clientIp, type HonoEnv } from "../lib/http"
import { hit } from "../lib/rate-limit"
import { SignInRefused, upsertLogtoUser } from "./account"
import {
  authorizeUrl,
  endSessionUrl,
  exchangeCode,
  OidcError,
  randomValue,
  verifyIdToken,
} from "./oidc"
import {
  clearSessionCookie,
  createSession,
  destroySession,
  readSession,
  sessionToken,
  setSessionCookie,
} from "./session"

/** How long a sign in at Logto may take. */
export const FLOW_TTL_MS = 10 * 60_000

type C = Context<HonoEnv>

const flowCookie = (ctx: Ctx) => (ctx.cfg.secureCookies ? "__Host-ab_oidc" : "ab_oidc")

/** We refused the last account: Logto must not sign the same one in again without asking. */
const refusedCookie = (ctx: Ctx) => (ctx.cfg.secureCookies ? "__Host-ab_refused" : "ab_refused")

const toLogin = (c: C, error: AuthErrorCode) => c.redirect(`/login?error=${error}`, 303)

/**
 * A same-origin path to land on after sign in, or null. Rejects absolute and scheme-relative
 * URLs, backslashes, control characters and API paths (open redirect).
 */
export function safeNextPath(next: string | undefined, appUrl: string): string | null {
  if (!next || next.length > 512) return null
  if (!next.startsWith("/") || next.startsWith("//") || /[\\\s\p{Cc}]/u.test(next)) return null
  try {
    const url = new URL(next, appUrl)
    if (url.origin !== new URL(appUrl).origin) return null
    if (url.pathname.startsWith("/api/")) return null
    return `${url.pathname}${url.search}${url.hash}`
  } catch {
    return null
  }
}

export function authRoutes() {
  const app = new Hono<HonoEnv>()
  app.use(bodyLimit({ maxSize: 8 * 1024 }))

  // ---- sign in and sign up: redirect to Logto --------------------------------------------------

  app.get("/sign-in", async (c) => {
    const ctx = c.get("ctx")
    const logto = ctx.cfg.logto
    if (!logto) return toLogin(c, "unavailable")
    const query = SignInQuery.safeParse({
      mode: c.req.query("mode") || undefined,
      next: c.req.query("next") || undefined,
    })
    const mode = query.success ? query.data.mode : "signIn"
    const next = query.success ? safeNextPath(query.data.next, ctx.cfg.appUrl) : null
    if (!(await hit(ctx, "signIn", clientIp(c)))) return toLogin(c, "rate")

    const state = randomValue()
    const nonce = randomValue()
    const verifier = randomValue()
    const binding = randomValue()
    let location: string
    try {
      const otherAccount = getCookie(c, refusedCookie(ctx)) !== undefined
      location = await authorizeUrl(ctx, logto, { state, nonce, verifier, mode, otherAccount })
    } catch (err) {
      console.warn("logto discovery failed", err instanceof Error ? err.message : "unknown")
      return toLogin(c, "failed")
    }
    const now = ctx.now()
    await ctx.db.insert(oidcFlows).values({
      stateHash: await sha256Hex(state),
      bindingHash: await sha256Hex(binding),
      nonce,
      codeVerifier: verifier,
      mode,
      nextPath: next,
      createdAt: now,
      expiresAt: now + FLOW_TTL_MS,
    })
    setCookie(c, flowCookie(ctx), binding, {
      httpOnly: true,
      secure: ctx.cfg.secureCookies,
      // Lax: the cookie must come back on Logto's top-level redirect to the callback.
      sameSite: "Lax",
      path: "/",
      maxAge: FLOW_TTL_MS / 1000,
    })
    return c.redirect(location, 302)
  })

  // ---- callback: code for tokens, ID token for a session -----------------------------------

  app.get("/callback", async (c) => {
    const ctx = c.get("ctx")
    const logto = ctx.cfg.logto
    if (!logto) return toLogin(c, "unavailable")
    const binding = getCookie(c, flowCookie(ctx))
    deleteCookie(c, flowCookie(ctx), { path: "/", secure: ctx.cfg.secureCookies })
    const state = c.req.query("state") ?? ""
    if (!state || state.length > 200 || !binding || binding.length > 200)
      return toLogin(c, "expired")

    // Single use, unexpired, and started in this browser.
    const now = ctx.now()
    const [flow] = await ctx.db
      .update(oidcFlows)
      .set({ usedAt: now })
      .where(
        and(
          eq(oidcFlows.stateHash, await sha256Hex(state)),
          eq(oidcFlows.bindingHash, await sha256Hex(binding)),
          isNull(oidcFlows.usedAt),
          gt(oidcFlows.expiresAt, now),
        ),
      )
      .returning()
    if (!flow) return toLogin(c, "expired")

    const error = c.req.query("error")
    if (error) return toLogin(c, error === "access_denied" ? "denied" : "failed")
    const code = c.req.query("code") ?? ""
    if (!code || code.length > 2048) return toLogin(c, "failed")

    let user: Awaited<ReturnType<typeof upsertLogtoUser>>
    try {
      const idToken = await exchangeCode(ctx, logto, { code, verifier: flow.codeVerifier })
      const claims = await verifyIdToken(ctx, logto, idToken, flow.nonce)
      user = await upsertLogtoUser(ctx, claims)
    } catch (err) {
      if (err instanceof SignInRefused) {
        setCookie(c, refusedCookie(ctx), "1", {
          httpOnly: true,
          secure: ctx.cfg.secureCookies,
          sameSite: "Lax",
          path: "/",
          maxAge: FLOW_TTL_MS / 1000,
        })
        return toLogin(c, err.code)
      }
      if (!(err instanceof OidcError)) throw err
      console.warn("logto sign in failed", err.message)
      return toLogin(c, "failed")
    }
    const token = await createSession(ctx, user.id, c.req.header("user-agent") ?? "")
    setSessionCookie(c, ctx, token)
    deleteCookie(c, refusedCookie(ctx), { path: "/", secure: ctx.cfg.secureCookies })
    await ctx.audit(flow.mode === "signUp" ? "login.logto_signup" : "login.logto", user.id)
    return c.redirect(flow.nextPath ?? "/", 303)
  })

  // Lets signed-out pages check the session without a 401 in the console.
  app.get("/session", async (c) => {
    const ctx = c.get("ctx")
    const session = await readSession(ctx, sessionToken(c, ctx))
    return c.json({ signedIn: session !== null })
  })

  app.post("/logout", async (c) => {
    const ctx = c.get("ctx")
    await destroySession(ctx, sessionToken(c, ctx))
    clearSessionCookie(c, ctx)
    const body: LogoutResponse = {
      ok: true,
      endSessionUrl: ctx.cfg.logto ? await endSessionUrl(ctx, ctx.cfg.logto) : null,
    }
    return c.json(body)
  })

  return app
}
