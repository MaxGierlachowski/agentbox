// The sign-in redirects under /api/auth. Every flow ends on the panel: signed in at `next` (a
// same-origin path, e.g. back to /api/edge/authorize) or `/`, else at `/?auth_error=<code>`
// (link_invalid, github_unavailable, github_failed, github_conflict, email_blocked).
import { randomBytes } from "node:crypto"
import { type Context, Hono } from "hono"
import { deleteCookie, getSignedCookie, setCookie, setSignedCookie } from "hono/cookie"
import type { CookieOptions } from "hono/utils/cookie"
import { createSession, SESSION_COOKIE } from "../api/session"
import type { Deps } from "../deps"
import { safeNext } from "../edge/login"
import { errorMessage } from "../log"
import {
  authorizeUrl,
  GITHUB_CALLBACK_PATH,
  GithubError,
  githubEnabled,
  githubIdentity,
  userForGithub,
} from "./github"
import { consumeLink } from "./link"

const STATE_COOKIE = "agentbox_github_state"
const STATE_TTL_S = 10 * 60

interface GithubState {
  state: string
  verifier: string
  next: string
  at: number
}

const fail = (c: Context, code: string) => c.redirect(`/?auth_error=${code}`)

/** Routes relative to /api/auth. `cookie` holds the session cookie attributes. */
export function authRoutes(d: Deps, cookie: CookieOptions) {
  const app = new Hono()
  const stateCookie = { ...cookie, path: GITHUB_CALLBACK_PATH, maxAge: STATE_TTL_S }

  async function signIn(c: Context, userId: string, via: string, next: string | undefined) {
    const session = await createSession(d, userId)
    setCookie(c, SESSION_COOKIE, session.token, { ...cookie, maxAge: session.maxAge })
    d.log.info("auth.signed_in", { user_id: userId, via })
    return c.redirect(safeNext(next) ?? "/")
  }

  app.get("/link", async (c) => {
    const token = c.req.query("token")
    const user = token ? await consumeLink(d, token) : null
    if (!user) return fail(c, "link_invalid")
    return signIn(c, user.id, "link", c.req.query("next"))
  })

  app.get("/github", async (c) => {
    const secret = d.config.secrets.sessionSecret
    if (!githubEnabled(d) || !secret) return fail(c, "github_unavailable")
    const state = randomBytes(24).toString("base64url")
    const verifier = randomBytes(32).toString("base64url")
    const next = safeNext(c.req.query("next")) ?? "/"
    const value = JSON.stringify({ state, verifier, next, at: d.clock.now().getTime() })
    await setSignedCookie(c, STATE_COOKIE, value, secret, stateCookie)
    return c.redirect(authorizeUrl(d, state, verifier))
  })

  app.get("/github/callback", async (c) => {
    const secret = d.config.secrets.sessionSecret
    if (!githubEnabled(d) || !secret) return fail(c, "github_unavailable")
    const raw = await getSignedCookie(c, secret, STATE_COOKIE)
    deleteCookie(c, STATE_COOKIE, stateCookie)
    const saved = raw ? (JSON.parse(raw) as GithubState) : null
    const code = c.req.query("code")
    const fresh = saved && d.clock.now().getTime() - saved.at < STATE_TTL_S * 1000
    if (!saved || !fresh || !code || c.req.query("state") !== saved.state) {
      d.log.warn("auth.github_rejected", { reason: c.req.query("error") ?? "state" })
      return fail(c, "github_failed")
    }
    try {
      const user = await userForGithub(d, await githubIdentity(d, code, saved.verifier))
      return await signIn(c, user.id, "github", saved.next)
    } catch (err) {
      d.log.warn("auth.github_failed", { error: errorMessage(err) })
      return fail(c, err instanceof GithubError ? err.code : "github_failed")
    }
  })

  return app
}
