// Pairs the Agentbox UI app with a real box, the way a user does it: the box opens a pairing window
// (Devices → Pair a device), the app gets the link (#iroh=…&pair=…&base=/hermes), redeems the code
// over iroh and then shows the box's board. The app here is the web build the desktop app ships
// (agentbox-ui desktop-app/dist-web, the same code as the Tauri window), in Chromium and WebKit, at a
// desktop and a phone size. Every pairing is a new device; all of them are revoked at the end.
//
//   BOX=https://127.0.0.1:38543 APP_DIST=…/desktop-app/dist-web E2E_PASSWORD=… \
//     EXPECT="Sample chat 399" bun e2e/vm/app-pairing.ts
// Screenshots go to e2e/vm/screenshots/app-pairing-*.png.
import { createReadStream, existsSync, statSync } from "node:fs"
import { mkdir } from "node:fs/promises"
import { createServer } from "node:http"
import { extname, join } from "node:path"
import { chromium, webkit } from "@playwright/test"

const BOX = process.env.BOX ?? "https://127.0.0.1:8443"
const APP_DIST = process.env.APP_DIST ?? ""
const PASSWORD = process.env.E2E_PASSWORD ?? ""
const EMAIL = process.env.E2E_EMAIL ?? "owner@example.com"
const EXPECT = process.env.EXPECT ?? ""
const OUT = join(import.meta.dir, "screenshots")
if (!existsSync(join(APP_DIST, "index.html"))) throw new Error("APP_DIST: the app's web build")
process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0" // the box's self-signed LAN certificate
await mkdir(OUT, { recursive: true })

// The owner's session on the box (password sign-in), for pairStart / list / revoke.
const origin = { origin: BOX, "content-type": "application/json" }
const login = await fetch(`${BOX}/api/auth/login`, {
  method: "POST",
  headers: origin,
  body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
})
const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0]
if (!login.ok || !cookie) throw new Error(`sign-in on the box failed: ${login.status}`)
const rpc = async <T>(path: string, json: unknown = {}): Promise<T> => {
  const r = await fetch(`${BOX}/api/rpc/${path}`, {
    method: "POST",
    headers: { ...origin, cookie },
    body: JSON.stringify({ json }),
  })
  if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`)
  return ((await r.json()) as { json: T }).json
}

// Static server for the app's web build (index.html fallback, like the desktop shell).
const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".wasm": "application/wasm",
  ".json": "application/json",
  ".ttf": "font/ttf",
  ".png": "image/png",
  ".svg": "image/svg+xml",
}
const server = createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname)
  let file = join(APP_DIST, p)
  if (!file.startsWith(APP_DIST) || !existsSync(file) || statSync(file).isDirectory())
    file = join(APP_DIST, "index.html")
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" })
  createReadStream(file).pipe(res)
})
await new Promise<void>((r) => server.listen(8822, "127.0.0.1", () => r()))

const VIEWPORTS = {
  desktop: { viewport: { width: 1440, height: 900 } },
  phone: {
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 3,
  },
}
const results: string[] = []
const before = new Set((await rpc<{ id: string }[]>("devices/list")).map((d) => d.id))
try {
  for (const [engineName, engine] of Object.entries({ chromium, webkit })) {
    const browser = await engine.launch()
    try {
      for (const [vpName, vp] of Object.entries(VIEWPORTS)) {
        const label = `${engineName} ${vpName}`
        const win = await rpc<{ pwaLink: string; code: string }>("devices/pairStart", {
          kind: "other",
        })
        if (!win.pwaLink.includes("base=%2Fhermes") && !win.pwaLink.includes("base=/hermes"))
          throw new Error(`pairing link without base: ${win.pwaLink}`)
        const ctx = await browser.newContext({ ...vp, locale: "en-GB" })
        const page = await ctx.newPage()
        const paths: string[] = []
        page.on("console", (m) => {
          if (/iroh|error/i.test(m.text())) paths.push(m.text().slice(0, 160))
        })
        await page.goto("http://127.0.0.1:8822/")
        const input = page.getByPlaceholder(/pairing link/i)
        await input.waitFor({ timeout: 60_000 })
        await input.fill(win.pwaLink)
        await page.getByText("Connect", { exact: true }).click()
        const t0 = Date.now()
        await page.getByText(EXPECT).first().waitFor({ timeout: 120_000 })
        await page.waitForTimeout(1500)
        await page.screenshot({ path: join(OUT, `app-pairing-${vpName}-${engineName}.png`) })
        results.push(`✔ ${label}: paired and showing the box's board after ${Date.now() - t0} ms`)
        console.log(results.at(-1))
        await ctx.close()
      }
    } finally {
      await browser.close()
    }
  }
  const devices = await rpc<{ id: string; name: string }[]>("devices/list")
  const added = devices.filter((d) => !before.has(d.id))
  console.log(
    `✔ ${added.length} devices registered on the box: ${added.map((d) => d.name).join(", ")}`,
  )
  if (added.length !== 4) throw new Error("expected 4 new devices")
  for (const d of added) await rpc("devices/revoke", { id: d.id })
  console.log("✔ revoked them again")
} finally {
  server.close()
}
console.log("\nAPP PAIRING PASSED")
