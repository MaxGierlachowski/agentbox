/**
 * Writes out/_headers (Cloudflare Workers static assets) after `next build`.
 *
 * The static export inlines small scripts (React flight data). A strict CSP allows them by their
 * SHA-256 hash, computed here per page from the exported HTML, so every page gets its own CSP
 * rule. `_headers` joins a header set by two matching rules with a comma (two policies, both
 * enforced), so the CSP lives only in the per-page rules, never in `/*`.
 */
import { createHash } from "node:crypto"
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"

const OUT = join(import.meta.dir, "..", "out")
const MAX_LINE = 2000

function htmlFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === "_next" ? [] : htmlFiles(path)
    return name.endsWith(".html") ? [path] : []
  })
}

/** out/boxes/provisioning.html → /boxes/provisioning, out/index.html → / */
function routeOf(file: string) {
  const rel = relative(OUT, file).replace(/\.html$/, "")
  if (rel === "index") return "/"
  return `/${rel.replace(/\/index$/, "")}`
}

export function inlineScriptHashes(html: string) {
  const hashes = new Set<string>()
  for (const m of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
    const body = m[1] ?? ""
    if (!body) continue
    hashes.add(`'sha256-${createHash("sha256").update(body, "utf8").digest("base64")}'`)
  }
  return [...hashes].sort()
}

/**
 * Sign in goes to Logto by top-level navigation (links, redirects), which CSP does not restrict,
 * so no Logto origin appears here.
 */
export function csp(hashes: string[]) {
  const script = ["'self'", ...hashes].join(" ")
  return [
    "default-src 'self'",
    `script-src ${script}`,
    "frame-src 'none'",
    "connect-src 'self'",
    "img-src 'self' data:",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self' https://checkout.stripe.com",
    "frame-ancestors 'none'",
    "upgrade-insecure-requests",
  ].join("; ")
}

const COMMON = [
  "Strict-Transport-Security: max-age=63072000; includeSubDomains; preload",
  "X-Content-Type-Options: nosniff",
  "Referrer-Policy: strict-origin-when-cross-origin",
  "Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()",
  "X-Frame-Options: DENY",
  "X-Robots-Tag: noindex, nofollow",
  "Cross-Origin-Opener-Policy: same-origin",
]

function main() {
  const rules: string[] = ["/*", ...COMMON.map((h) => `  ${h}`), ""]
  rules.push("/_next/static/*", "  Cache-Control: public, max-age=31536000, immutable", "")
  // The sign in pages of Logto use the font too (apps/cloud/logto/sign-in.css).
  rules.push("/brand/*", "  Access-Control-Allow-Origin: *", "")
  const pages = htmlFiles(OUT)
    .map((file) => ({ route: routeOf(file), html: readFileSync(file, "utf8") }))
    .filter((p) => p.route !== "/_not-found")
    .sort((a, b) => a.route.localeCompare(b.route))
  for (const { route, html } of pages) {
    const policy = csp(inlineScriptHashes(html))
    const line = `  Content-Security-Policy: ${policy}`
    if (line.length > MAX_LINE)
      throw new Error(`CSP for ${route} is ${line.length} characters, over the ${MAX_LINE} limit`)
    // HTML is never cached long: a deploy must replace it together with its hashes.
    rules.push(route, line, "  Cache-Control: no-cache", "")
  }
  writeFileSync(join(OUT, "_headers"), rules.join("\n"))
  console.log(`out/_headers: ${pages.length} pages with per-page CSP`)
}

if (import.meta.main) main()
