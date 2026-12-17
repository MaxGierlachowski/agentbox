/**
 * Local development server: the same Hono app on Bun with a SQLite file as D1, the fake
 * provider and a reconcile tick every 2 seconds. Serves the panel from ../cloud-web/out.
 *
 *   bun run --cwd apps/cloud dev        # http://localhost:8788
 */
import { existsSync, mkdirSync, statSync } from "node:fs"
import { join, normalize } from "node:path"
import { openSqliteD1 } from "@workspace/cloud-db/testing"
import { createApp } from "./app"
import { tick } from "./boxes/reconcile"
import { createCtx } from "./ctx"
import type { Env } from "./env"

const port = Number(process.env.PORT ?? 8788)
const dataDir = join(import.meta.dir, "..", ".data")
mkdirSync(dataDir, { recursive: true })
const webRoot = join(import.meta.dir, "..", "..", "cloud-web", "out")

/** Static export with clean URLs: /boxes → boxes.html or boxes/index.html. */
const assets = {
  async fetch(request: Request) {
    const path = decodeURIComponent(new URL(request.url).pathname)
    const base = normalize(join(webRoot, path))
    if (!base.startsWith(webRoot)) return new Response("Not found", { status: 404 })
    const candidates = [base, `${base}.html`, join(base, "index.html")]
    for (const file of candidates) {
      if (existsSync(file) && statSync(file).isFile()) return new Response(Bun.file(file))
    }
    const notFound = join(webRoot, "404.html")
    if (existsSync(notFound)) return new Response(Bun.file(notFound), { status: 404 })
    return new Response(
      existsSync(webRoot)
        ? "Not found"
        : "Panel not built: run `bun run --cwd apps/cloud-web build`.",
      { status: 404 },
    )
  },
}

const env: Env = {
  DB: openSqliteD1(join(dataDir, "dev.sqlite")) as never,
  ASSETS: assets,
  APP_URL: process.env.APP_URL ?? `http://localhost:${port}`,
  BOX_DOMAIN: process.env.BOX_DOMAIN ?? "box.localhost",
  PROVIDER: "fake",
  ENVIRONMENT: "development",
  TURNSTILE_SITE_KEY: process.env.TURNSTILE_SITE_KEY ?? "",
  STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
  STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET,
  STRIPE_PRICE_STANDARD: process.env.STRIPE_PRICE_STANDARD,
  RESEND_API_KEY: process.env.RESEND_API_KEY,
  MAIL_FROM: process.env.MAIL_FROM,
  TURNSTILE_SECRET: process.env.TURNSTILE_SECRET,
  CLAIM_SIGNING_KEY: process.env.CLAIM_SIGNING_KEY,
}

const app = createApp()
Bun.serve({ port, hostname: "127.0.0.1", fetch: (req) => app.fetch(req, env) })

const ctx = createCtx(env)
let running = false
setInterval(async () => {
  if (running) return
  running = true
  try {
    await tick(ctx)
  } catch (err) {
    console.error("tick failed", err)
  } finally {
    running = false
  }
}, 2000)

console.log(`agentbox cloud dev server on http://localhost:${port} (fake provider)`)
