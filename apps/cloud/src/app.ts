import { RPCHandler } from "@orpc/server/fetch"
import {
  BoxReport,
  DevStartTrialRequest,
  type EdgeBox,
  type PublicConfig,
} from "@workspace/cloud-contract"
import { TEAM_HEADER } from "@workspace/cloud-contract/constants"
import { boxes } from "@workspace/cloud-db"
import { eq } from "drizzle-orm"
import { type Context, Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { applyLogtoEvent, type LogtoWebhookEvent } from "./auth/account"
import { authRoutes } from "./auth/routes"
import { readSession, sessionToken, setSessionCookie } from "./auth/session"
import {
  handleStripeEvent,
  returnFromStripe,
  type StripeEvent,
  startDevTrial,
} from "./billing/service"
import { verifyStripeSignature } from "./billing/stripe"
import { applyCallback, applyInstallStep, readSystem, reconcileNow } from "./boxes/reconcile"
import { boxAtHost, boxByToken, isOpenable, UserError } from "./boxes/service"
import { type AppOptions, createCtx } from "./ctx"
import { googleBoxRoutes, googleOwnerRoutes } from "./google/routes"
import { hmacSha256Hex, timingSafeEqual } from "./lib/crypto"
import {
  apiHeaders,
  clientIp,
  FALLBACK_PAGE_CSP,
  type HonoEnv,
  originCheck,
  setBaseHeaders,
} from "./lib/http"
import { relayAccess, saveRelayAccess } from "./relay"
import { router } from "./rpc/router"
import { signInRoutes } from "./signin/routes"
import { boxPeople, mayOpen, switchTeam } from "./team/service"

export const VERSION = "0.1.0"

export function createApp(opts: AppOptions = {}) {
  const app = new Hono<HonoEnv>()
  const rpc = new RPCHandler(router)

  for (const path of ["/api/*", "/from-box", "/connect-google", "/.well-known/agentbox"]) {
    app.use(path, async (c, next) => {
      c.set("ctx", createCtx(c.env, opts))
      await next()
    })
    app.use(path, apiHeaders)
  }
  app.use("/api/*", originCheck)

  app.get("/api/healthz", async (c) => {
    const ctx = c.get("ctx")
    const last = await readSystem(ctx, "last_cron_at")
    return c.json({
      ok: true,
      version: VERSION,
      environment: c.env.ENVIRONMENT,
      backends: [...ctx.backends().keys()],
      lastCronAt: last ? new Date(Number(last)).toISOString() : null,
    })
  })

  app.get("/api/config", (c) => {
    const { cfg } = c.get("ctx")
    const body: PublicConfig = {
      authConfigured: cfg.logto !== null,
      accountUrl: cfg.logto?.accountUrl ?? null,
      billingConfigured: cfg.stripe !== null,
      environment: cfg.dev ? "development" : "production",
      boxDomain: cfg.boxDomain,
      emailConfigured: cfg.mail !== null,
      planForAce: cfg.planForAce,
      journey: cfg.journey,
    }
    return c.json(body)
  })

  app.route("/api/auth", authRoutes())
  app.route("/", signInRoutes())

  // Logto webhook (optional): keeps email and name in step, deletes accounts deleted in Logto.
  app.post("/api/logto/webhook", bodyLimit({ maxSize: 256 * 1024 }), async (c) => {
    const ctx = c.get("ctx")
    const secret = ctx.cfg.logto?.webhookSecret
    if (!secret) return c.json({ error: "Logto webhook is not configured." }, 503)
    const payload = await c.req.text()
    const signature = (c.req.header("logto-signature-sha-256") ?? "").trim().toLowerCase()
    if (!signature || !timingSafeEqual(await hmacSha256Hex(secret, payload), signature))
      return c.json({ error: "Invalid signature." }, 400)
    let event: LogtoWebhookEvent
    try {
      event = JSON.parse(payload) as LogtoWebhookEvent
      if (typeof event !== "object" || event === null) throw new Error("shape")
    } catch {
      return c.json({ error: "Invalid event." }, 400)
    }
    const result = await applyLogtoEvent(ctx, event)
    return c.json({ received: true, result })
  })

  app.post("/api/stripe/webhook", bodyLimit({ maxSize: 512 * 1024 }), async (c) => {
    const ctx = c.get("ctx")
    if (!ctx.cfg.stripe) return c.json({ error: "Billing is not configured." }, 503)
    const payload = await c.req.text()
    const valid = await verifyStripeSignature(
      payload,
      c.req.header("stripe-signature"),
      ctx.cfg.stripe.webhookSecret,
      ctx.now(),
    )
    if (!valid) return c.json({ error: "Invalid signature." }, 400)
    let event: StripeEvent
    try {
      event = JSON.parse(payload) as StripeEvent
      if (typeof event.id !== "string" || typeof event.type !== "string" || !event.data?.object)
        throw new Error("shape")
    } catch {
      return c.json({ error: "Invalid event." }, 400)
    }
    const processed = await handleStripeEvent(ctx, event)
    if (processed) await kickReconcile(c)
    return c.json({ received: true, duplicate: !processed })
  })

  // Checkout and the customer portal send the customer here, then on to the panel.
  app.get("/api/billing/return", async (c) => {
    const ctx = c.get("ctx")
    const token = sessionToken(c, ctx)
    let session = await readSession(ctx, token)
    // They may have switched the team in another tab while they were at Stripe.
    const team = c.req.query("team")
    if (session && team && team !== session.customer.id) {
      await switchTeam(ctx, session, team).catch(() => {})
      session = await readSession(ctx, token)
    }
    if (!session || session.role === "member") return c.redirect("/boxes", 303)
    // Not their box: just show what they have.
    const page = await returnFromStripe(ctx, session.customer, c.req.query()).catch(() => "/boxes")
    await kickReconcile(c)
    return c.redirect(page, 303)
  })

  // A box links here. The browser may work in another team, or be signed out.
  app.get("/from-box", async (c) => {
    const ctx = c.get("ctx")
    const token = sessionToken(c, ctx)
    let session = await readSession(ctx, token)
    if (!session) {
      const { pathname, search } = new URL(c.req.url)
      return c.redirect(`/login?${new URLSearchParams({ next: `${pathname}${search}` })}`, 303)
    }
    const box = await ctx.db.query.boxes.findFirst({
      where: eq(boxes.id, c.req.query("box") ?? ""),
    })
    if (box && box.customerId !== session.customer.id) {
      await switchTeam(ctx, session, box.customerId).catch(() => {})
      session = await readSession(ctx, token)
    }
    const to = c.req.query("to") ?? ""
    if (to === "account") return c.redirect("/account", 303)
    const admin = session?.role !== "member"
    const { journey } = ctx.cfg
    const pages = new Map([["access", journey ? "/access" : "/team"]])
    // In the new journey the billing page tells members who takes care of it.
    if (admin || journey) pages.set("billing", "/billing")
    if (admin) pages.set("new", "/new")
    // Somebody without access to the box must not take its links for their own billing.
    const inTeam = session && box?.customerId === session.customer.id
    return c.redirect((inTeam && pages.get(to)) || "/boxes", 303)
  })

  // Development only: start a trial without Stripe (replaces the panel e2e's database edit).
  app.post("/api/dev/start-trial", bodyLimit({ maxSize: 4 * 1024 }), async (c) => {
    const ctx = c.get("ctx")
    if (!ctx.cfg.dev) return c.json({ error: "Not found." }, 404)
    const session = await readSession(ctx, sessionToken(c, ctx))
    if (!session) return c.json({ error: "Sign in to continue." }, 401)
    const input = DevStartTrialRequest.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return c.json({ error: "boxId is required." }, 400)
    try {
      await startDevTrial(ctx, session.customer, input.data.boxId)
    } catch (err) {
      if (!(err instanceof UserError)) throw err
      return c.json({ error: err.message }, err.code === "NOT_FOUND" ? 404 : 409)
    }
    await kickReconcile(c)
    return c.json({ ok: true })
  })

  // Big enough for the devices of a large team.
  app.post("/api/box/callback", bodyLimit({ maxSize: 64 * 1024 }), async (c) => {
    const ctx = c.get("ctx")
    const authorization = c.req.header("authorization")
    const parsed = BoxReport.safeParse(await c.req.json().catch(() => null))
    if (!authorization || !parsed.success) return c.json({ error: "Invalid request." }, 400)
    const box = await boxByToken(ctx, parsed.data.box_id, authorization)
    if (!box) return c.json({ error: "Unauthorized." }, 401)
    if ("step" in parsed.data) {
      await applyInstallStep(ctx, box, parsed.data.step)
      return c.json({ ok: true })
    }
    const { box_id: _, ...callback } = parsed.data
    await applyCallback(ctx, box, callback)
    await saveRelayAccess(ctx, box.id, callback)
    // The first visit makes the edge get a certificate for this box: do that before the customer does.
    if (callback.edge_trusted && !box.edgeTrusted)
      inBackground(
        c,
        ctx.http(`https://${box.name}.${ctx.cfg.boxDomain}/`, { method: "HEAD" }).catch(() => {}),
      )
    const members = callback.members ?? []
    const may = await Promise.all(members.map((id) => mayOpen(ctx, box.id, id)))
    const gone = members.filter((_, i) => !may[i])
    // Only a box that asks for them gets names and addresses.
    const people = callback.members_in_box ? await boxPeople(ctx, box) : undefined
    // What people of the box enter as server in the apps. Without an edge nothing answers there.
    const host = ctx.cfg.edgePublicKey ? `${box.name}.${ctx.cfg.boxDomain}` : undefined
    const relay = ctx.cfg.relayUrl ? { url: ctx.cfg.relayUrl } : null
    return c.json({ ok: true, gone, people, host, google: ctx.cfg.google !== null, relay })
  })

  app.route("/api/box/google", googleBoxRoutes())
  app.route("/", googleOwnerRoutes())

  // Asked by the edge's Caddy before it requests a certificate: 200 only for hosts with a box.
  app.get("/api/edge/host", async (c) => {
    const ctx = c.get("ctx")
    const domain = c.req.query("domain") ?? ""
    const exists = domain === ctx.cfg.boxDomain || (await boxAtHost(ctx, domain)) !== undefined
    return exists ? c.body(null, 200) : c.json({ error: "Not found." }, 404)
  })

  // Asked by the edge before it passes a sign in on to a box, which has people we do not know.
  app.get("/api/edge/box", async (c) => {
    const ctx = c.get("ctx")
    const box = await boxAtHost(ctx, c.req.query("host") ?? "")
    if (!box || !isOpenable(ctx, box)) return c.json({ error: "Not found." }, 404)
    return c.json({ boxId: box.id, endpointId: box.endpointId } satisfies EdgeBox)
  })

  // Asked by the edge while a team member uses a box: 200 until they are removed.
  app.get("/api/edge/access", async (c) => {
    const allowed = await mayOpen(c.get("ctx"), c.req.query("box") ?? "", c.req.query("user") ?? "")
    return allowed ? c.body(null, 200) : c.json({ error: "No access." }, 403)
  })

  // Asked by the relay when a box, a device or the edge connects to it.
  app.get("/api/relay/access", async (c) => {
    const access = await relayAccess(c.get("ctx"), c.req.query("endpoint") ?? "")
    return access ? c.json(access) : c.json({ error: "No access." }, 403)
  })

  app.use("/api/rpc/*", bodyLimit({ maxSize: 64 * 1024 }), async (c, next) => {
    // Procedures answer GET (reads) and POST (everything else) only.
    if (c.req.method !== "GET" && c.req.method !== "POST")
      return c.json({ error: "Method not allowed." }, 405)
    const ctx = c.get("ctx")
    const token = sessionToken(c, ctx)
    const session = await readSession(ctx, token)
    if (session?.refreshed && token) setSessionCookie(c, ctx, token)
    const { matched, response } = await rpc.handle(c.req.raw, {
      prefix: "/api/rpc",
      context: { ctx, session, ip: clientIp(c), team: c.req.header(TEAM_HEADER) },
    })
    if (!matched) return next()
    if (response.ok && BOX_ACTION.test(c.req.path)) await kickReconcile(c)
    return c.newResponse(response.body, response)
  })

  app.all("/api/*", (c) => c.json({ error: "Not found." }, 404))

  // Paths no asset matched (and the framework's internal not-found route): the panel's 404 page,
  // with the security headers the assets' `_headers` file would give a page.
  app.all("*", (c) => servePanel(c.env.ASSETS, c.req.raw))

  return app
}

type Assets = { fetch(request: Request): Promise<Response> }

export async function servePanel(assets: Assets | undefined, request: Request) {
  const url = new URL(request.url)
  let res: Response | null = null
  if (assets && !url.pathname.startsWith("/_not-found")) res = await assets.fetch(request)
  if (!res || res.status === 404) {
    const page = assets ? await assets.fetch(new Request(new URL("/404", url))) : null
    res = page?.ok
      ? new Response(request.method === "HEAD" ? null : page.body, {
          status: 404,
          headers: page.headers,
        })
      : new Response("Not found", { status: 404, headers: { "content-type": "text/plain" } })
  }
  const out = new Response(res.body, res)
  setBaseHeaders(out.headers)
  // Pages reach the Worker only as 404s in production (assets serve the rest with _headers).
  if (out.status === 404) {
    if (!out.headers.has("Content-Security-Policy"))
      out.headers.set("Content-Security-Policy", FALLBACK_PAGE_CSP)
    out.headers.set("Cache-Control", "no-store")
  }
  return out
}

/** What a customer clicks and then watches: worth more than the next cron tick. */
const BOX_ACTION = /^\/api\/rpc\/boxes\/(start|stop|retry|delete)$/

/** Starts provisioning right away instead of waiting for the next cron tick. */
async function kickReconcile(c: Context<HonoEnv>) {
  const work = reconcileNow(c.get("ctx")).catch(() =>
    console.warn("reconcile after request failed"),
  )
  if (!inBackground(c, work)) await work
}

/** Hands work to the Worker's waitUntil; false without an execution context (tests, Bun dev). */
function inBackground(
  c: { executionCtx: { waitUntil(p: Promise<unknown>): void } },
  work: Promise<unknown>,
) {
  try {
    c.executionCtx.waitUntil(work)
    return true
  } catch {
    return false
  }
}
