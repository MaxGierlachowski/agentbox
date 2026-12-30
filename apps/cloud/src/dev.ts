/**
 * Local development server: the same Hono app on Bun with a SQLite file as D1, the fake
 * provider and a reconcile tick every 2 seconds. Serves the panel from ../cloud-web/out.
 *
 * Sign in: `LOGTO_ENDPOINT=mock` (the default here) serves a mock Logto under /__mock-logto that
 * signs in any email without a password. Set LOGTO_ENDPOINT, LOGTO_APP_ID and LOGTO_APP_SECRET to
 * use a real Logto tenant (redirect URI http://localhost:8788/api/auth/callback).
 *
 *   bun run --cwd apps/cloud dev        # http://localhost:8788
 */
import { existsSync, mkdirSync, statSync } from "node:fs"
import { join, normalize } from "node:path"
import { openSqliteD1 } from "@workspace/cloud-db/testing"
import { createApp } from "./app"
import { createMockIdp, mockSub } from "./auth/mock-idp"
import { tick } from "./boxes/reconcile"
import { createCtx } from "./ctx"
import { type Env, MOCK_IDP_PATH } from "./env"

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

const appUrl = process.env.APP_URL ?? `http://localhost:${port}`
const logtoEndpoint = process.env.LOGTO_ENDPOINT ?? "mock"
const useMock = logtoEndpoint === "mock"

const env: Env = {
  DB: openSqliteD1(join(dataDir, process.env.DEV_DB ?? "dev.sqlite")) as never,
  ASSETS: assets,
  APP_URL: appUrl,
  BOX_DOMAIN: process.env.BOX_DOMAIN ?? "box.localhost",
  BACKENDS: process.env.BACKENDS ?? "fake",
  HCLOUD_TOKEN: process.env.HCLOUD_TOKEN,
  PROXMOX_API_URL: process.env.PROXMOX_API_URL,
  PROXMOX_TOKEN: process.env.PROXMOX_TOKEN,
  ENVIRONMENT: "development",
  LOGTO_ENDPOINT: logtoEndpoint,
  LOGTO_APP_ID: useMock ? "mock-app" : process.env.LOGTO_APP_ID,
  LOGTO_APP_SECRET: useMock ? "mock-secret" : process.env.LOGTO_APP_SECRET,
  LOGTO_ACCOUNT_URL: process.env.LOGTO_ACCOUNT_URL,
  LOGTO_M2M_APP_ID: useMock ? "mock-m2m" : process.env.LOGTO_M2M_APP_ID,
  LOGTO_M2M_APP_SECRET: useMock ? "mock-m2m-secret" : process.env.LOGTO_M2M_APP_SECRET,
  LOGTO_MANAGEMENT_RESOURCE: process.env.LOGTO_MANAGEMENT_RESOURCE,
  LOGTO_WEBHOOK_SECRET: process.env.LOGTO_WEBHOOK_SECRET,
  STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
  STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET,
  STRIPE_PRICE_STANDARD: process.env.STRIPE_PRICE_STANDARD,
  CLAIM_SIGNING_KEY: process.env.CLAIM_SIGNING_KEY,
  JOURNEY: process.env.JOURNEY,
}

const mock = useMock
  ? await createMockIdp({
      endpoint: `${appUrl}${MOCK_IDP_PATH}`,
      clientId: "mock-app",
      clientSecret: "mock-secret",
      m2m: { id: "mock-m2m", secret: "mock-m2m-secret" },
    })
  : null

// For signing in in the apps with a password.
mock?.users.set("ada@example.com", {
  id: await mockSub("ada@example.com"),
  password: "agentbox-dev",
  name: "Ada Lovelace",
})

/** The Worker's outbound calls to the mock IdP stay in process. */
const devFetch = async (input: string | URL | Request, init?: RequestInit) => {
  const request = new Request(input, init)
  return (await mock?.handle(request)) ?? fetch(request)
}

const app = createApp({ fetch: devFetch })
Bun.serve({
  port,
  hostname: "127.0.0.1",
  fetch: async (req) => {
    // Requests reach Bun as http://127.0.0.1:<port>; the mock IdP answers on APP_URL.
    const url = new URL(req.url)
    if (mock && url.pathname.startsWith(`${MOCK_IDP_PATH}/`)) {
      const res = await mock.handle(new Request(`${appUrl}${url.pathname}${url.search}`, req))
      if (res) return res
    }
    return app.fetch(req, env)
  },
})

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

console.log(
  `agentbox cloud dev server on http://localhost:${port} (fake provider, ${useMock ? "mock Logto" : `Logto ${logtoEndpoint}`})`,
)
