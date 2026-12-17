// Tiny static server for the Playwright suite: serves LANDING_DIST (default dist) like the
// Cloudflare asset handler does. /x/ maps to /x/index.html, unknown paths get 404.html with 404.
import { existsSync, statSync } from "node:fs"
import { join, normalize, resolve } from "node:path"

const root = resolve(import.meta.dir, "..", process.env.LANDING_DIST ?? "dist")
const port = Number(process.env.LANDING_PORT ?? 4410)

function file(path: string): string | undefined {
  const full = normalize(join(root, path))
  if (!full.startsWith(root)) return undefined
  if (existsSync(full) && statSync(full).isFile()) return full
  const index = join(full, "index.html")
  if (path.endsWith("/") && existsSync(index)) return index
  return undefined
}

Bun.serve({
  port,
  hostname: "127.0.0.1",
  fetch(req) {
    const path = decodeURIComponent(new URL(req.url).pathname)
    const found = file(path)
    if (found) return new Response(Bun.file(found))
    // /x without the trailing slash redirects like the trailingSlash: "always" site.
    if (!path.endsWith("/") && file(`${path}/`)) {
      return Response.redirect(`${path}/`, 308)
    }
    return new Response(Bun.file(join(root, "404.html")), {
      status: 404,
      headers: { "content-type": "text/html; charset=utf-8" },
    })
  },
})
console.log(`serving ${root} on http://127.0.0.1:${port}`)
