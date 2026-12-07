// The api role: the panel, its API (oRPC), sign-in, Stripe webhooks, box callback and health on
// one Hono app.
import { RPCHandler } from "@orpc/server/fetch"
import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { getCookie, setCookie } from "hono/cookie"
import { secureHeaders } from "hono/secure-headers"
import { clientIp } from "../auth/link"
import { authRoutes } from "../auth/routes"
import { FakeBilling } from "../billing/fake"
import { eventOf } from "../billing/fixtures"
import { handleEvent, receiveWebhook, WEBHOOK_PATH } from "../billing/webhook"
import { handleReport } from "../boxes/callback"
import { CALLBACK_PATH } from "../boxes/provision"
import type { Deps } from "../deps"
import { AUTHORIZE_PATH } from "../edge/login"
import { createPanelHandler } from "../panel"
import { authorizeEdge } from "./edge-authorize"
import { createRouter } from "./router"
import { createSession, SESSION_COOKIE, userByEmail, userForSession } from "./session"

export const DEV_EMAIL = "dev@agentbox.localhost"

/** `panelRoot`: the panel's static export (see `resolvePanelRoot`); without it only the API. */
export function createApi(d: Deps, { panelRoot }: { panelRoot?: string | null } = {}) {
  const app = new Hono()
  const secure = !d.config.dev || d.config.appUrl.startsWith("https://")
  const cookie = { httpOnly: true, secure, sameSite: "Lax" as const, path: "/" }
  const rpc = new RPCHandler(createRouter(d, cookie))
  const appOrigin = new URL(d.config.appUrl).origin

  app.use(secureHeaders())
  app.get("/healthz", (c) => c.text("ok"))

  app.post(CALLBACK_PATH, bodyLimit({ maxSize: 16 * 1024 }), async (c) => {
    const auth = c.req.header("authorization") ?? ""
    const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : undefined
    const result = await handleReport(d, bearer, await c.req.json().catch(() => null))
    if (result.status !== 200)
      d.log.warn("box.callback_rejected", { status: result.status, reason: result.error })
    return c.json(result.error ? { error: result.error } : { ok: true }, result.status)
  })

  app.get(AUTHORIZE_PATH, (c) => authorizeEdge(d, c))

  app.route("/api/auth", authRoutes(d, cookie))

  app.post(WEBHOOK_PATH, bodyLimit({ maxSize: 256 * 1024 }), async (c) => {
    const result = await receiveWebhook(d, await c.req.text(), c.req.header("stripe-signature"))
    return c.json(result.body, result.status)
  })

  // Development only: sign in without mail, and finish a fake Checkout as if Stripe called back.
  if (d.config.env === "dev") {
    app.get("/api/dev/login", async (c) => {
      const user = await userByEmail(d, DEV_EMAIL)
      const session = await createSession(d, user.id)
      setCookie(c, SESSION_COOKIE, session.token, { ...cookie, maxAge: session.maxAge })
      return c.redirect("/")
    })
    app.get("/api/dev/checkout", async (c) => {
      if (!(d.billing instanceof FakeBilling)) return c.notFound()
      const { session } = d.billing.completeCheckout(c.req.query("session") ?? "")
      const created = Math.floor(d.clock.now().getTime() / 1000)
      const id = `evt_dev_${session.id}`
      await handleEvent(d, eventOf("checkout.session.completed", session, { id, created }))
      return c.redirect("/?checkout=success")
    })
  }

  app.use("/api/rpc/*", bodyLimit({ maxSize: 64 * 1024 }), async (c, next) => {
    // Cookie-authenticated writes must come from the panel's own origin.
    const origin = c.req.header("origin")
    if (c.req.method !== "GET" && origin !== appOrigin && d.config.env !== "dev")
      return c.json({ error: "cross-origin request rejected" }, 403)
    const sessionToken = getCookie(c, SESSION_COOKIE)
    const context = {
      user: await userForSession(d, sessionToken),
      sessionToken,
      ip: clientIp(c.req.header("x-forwarded-for")),
      setCookies: [] as string[],
    }
    const { matched, response } = await rpc.handle(c.req.raw, { prefix: "/api/rpc", context })
    if (!matched) return next()
    for (const v of context.setCookies) response.headers.append("set-cookie", v)
    return response
  })

  if (panelRoot) {
    const panel = createPanelHandler(panelRoot)
    app.get("*", (c, next) => (c.req.path.startsWith("/api/") ? next() : panel(c.req.path)))
  }

  app.notFound((c) => c.json({ error: "not found" }, 404))
  app.onError((err, c) => {
    d.log.error("api.error", { path: c.req.path, error: err.message })
    return c.json({ error: "internal error" }, 500)
  })
  return app
}
