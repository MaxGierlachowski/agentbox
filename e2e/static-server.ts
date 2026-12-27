/**
 * Serves the static export (apps/web/out) and proxies /api, /auth, /hermes, /browser/stream to the mock
 * server, like `next dev` rewrites do. Used by Playwright so tests never wait for cold dev compiles.
 *
 *   WEB_PORT=3199 MOCK_PORT=7799 bun e2e/static-server.ts
 */
import { existsSync, statSync } from "node:fs"
import { join, normalize } from "node:path"

const PORT = Number(process.env.WEB_PORT ?? 3199)
const MOCK = `http://127.0.0.1:${process.env.MOCK_PORT ?? 7799}`
const ROOT = join(import.meta.dir, "../apps/web/out")
const PROXIED = ["/api/", "/auth/", "/hermes", "/browser/stream", "/__mock/"]

if (!existsSync(join(ROOT, "index.html"))) {
  console.error(`No static export at ${ROOT}. Run: bun run --cwd apps/web build`)
  process.exit(1)
}

function resolveFile(pathname: string): string | null {
  const clean = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, "")
  const candidates = [clean, join(clean, "index.html"), `${clean}.html`]
  for (const c of candidates) {
    const p = join(ROOT, c)
    if (p.startsWith(ROOT) && existsSync(p) && statSync(p).isFile()) return p
  }
  return null
}

Bun.serve({
  hostname: "127.0.0.1",
  port: PORT,
  async fetch(req) {
    const url = new URL(req.url)
    if (PROXIED.some((p) => url.pathname.startsWith(p))) {
      return fetch(new Request(MOCK + url.pathname + url.search, req))
    }
    const file = resolveFile(url.pathname)
    if (file) return new Response(Bun.file(file))
    const notFound = join(ROOT, "404.html")
    return existsSync(notFound)
      ? new Response(Bun.file(notFound), { status: 404 })
      : new Response("Not found", { status: 404 })
  },
})
console.log(`static export on http://127.0.0.1:${PORT} (mock ${MOCK})`)
