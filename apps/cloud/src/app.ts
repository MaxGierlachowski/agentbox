import { RPCHandler } from "@orpc/server/fetch"
import { BoxCallback, type PublicConfig } from "@workspace/cloud-contract"
import { boxes } from "@workspace/cloud-db"
import { eq } from "drizzle-orm"
import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { authRoutes } from "./auth/routes"
import { readSession, sessionToken } from "./auth/session"
import { handleStripeEvent, type StripeEvent } from "./billing/service"
import { verifyStripeSignature } from "./billing/stripe"
import { applyCallback, readSystem, reconcileBoxes, runJobs } from "./boxes/reconcile"
import { type AppOptions, createCtx } from "./ctx"
import { sha256Hex, timingSafeEqual } from "./lib/crypto"
import { apiHeaders, clientIp, type HonoEnv, originCheck } from "./lib/http"
import { router } from "./rpc/router"

export const VERSION = "0.1.0"

export function createApp(opts: AppOptions = {}) {
  const app = new Hono<HonoEnv>()
  const rpc = new RPCHandler(router)

  app.use("/api/*", async (c, next) => {
    c.set("ctx", createCtx(c.env, opts))
    await next()
  })
  app.use("/api/*", apiHeaders)
  app.use("/api/*", originCheck)

  app.get("/api/healthz", async (c) => {
    const ctx = c.get("ctx")
    const last = await readSystem(ctx, "last_cron_at")
    return c.json({
      ok: true,
      version: VERSION,
      environment: c.env.ENVIRONMENT,
      provider: ctx.cfg.provider,
      lastCronAt: last ? new Date(Number(last)).toISOString() : null,
    })
  })

  app.get("/api/config", (c) => {
    const { cfg } = c.get("ctx")
    const body: PublicConfig = {
      turnstileSiteKey: cfg.turnstileSiteKey,
      billingConfigured: cfg.stripe !== null,
      emailLoginAvailable: cfg.mail !== null,
      environment: cfg.dev ? "development" : "production",
    }
    return c.json(body)
  })

  app.route("/api/auth", authRoutes())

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
    if (processed && event.type.startsWith("customer.subscription.")) {
      // Start provisioning right away instead of waiting for the next cron tick.
      const work = reconcileBoxes(ctx)
        .then(() => runJobs(ctx))
        .catch(() => console.warn("post-webhook reconcile failed"))
      if (!inBackground(c, work)) await work
    }
    return c.json({ received: true, duplicate: !processed })
  })

  app.post("/api/box/callback", bodyLimit({ maxSize: 4 * 1024 }), async (c) => {
    const ctx = c.get("ctx")
    const auth = c.req.header("authorization") ?? ""
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : ""
    const parsed = BoxCallback.safeParse(await c.req.json().catch(() => null))
    if (!token || !parsed.success) return c.json({ error: "Invalid request." }, 400)
    const box = await ctx.db.query.boxes.findFirst({ where: eq(boxes.id, parsed.data.box_id) })
    const ok =
      box?.callbackTokenHash &&
      !["destroying", "deleted"].includes(box.state) &&
      timingSafeEqual(await sha256Hex(token), box.callbackTokenHash)
    if (!box || !ok) return c.json({ error: "Unauthorized." }, 401)
    const { box_id: _, ...callback } = parsed.data
    await applyCallback(ctx, box, callback)
    return c.json({ ok: true })
  })

  app.use("/api/rpc/*", bodyLimit({ maxSize: 64 * 1024 }), async (c, next) => {
    const ctx = c.get("ctx")
    const session = await readSession(ctx, sessionToken(c, ctx))
    const { matched, response } = await rpc.handle(c.req.raw, {
      prefix: "/api/rpc",
      context: { ctx, session, ip: clientIp(c) },
    })
    if (matched) return c.newResponse(response.body, response)
    await next()
  })

  app.all("/api/*", (c) => c.json({ error: "Not found." }, 404))

  // Everything else is the panel (static export served by Workers Static Assets).
  app.all("*", async (c) => {
    if (!c.env.ASSETS) return c.text("Not found", 404)
    return c.env.ASSETS.fetch(c.req.raw)
  })

  return app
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
