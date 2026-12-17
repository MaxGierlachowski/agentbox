import { expect, test } from "bun:test"
import { csp, inlineScriptHashes } from "./headers"

test("hashes inline scripts only", () => {
  const html = `<script src="/a.js"></script><script>alert(1)</script><script async="">x()</script>`
  const hashes = inlineScriptHashes(html)
  expect(hashes).toHaveLength(2)
  expect(hashes[0]).toMatch(/^'sha256-[A-Za-z0-9+/=]+'$/)
})

test("turnstile is allowed only where asked", () => {
  expect(csp([], false)).not.toContain("challenges.cloudflare.com")
  expect(csp([], true)).toContain("frame-src https://challenges.cloudflare.com")
  expect(csp(["'sha256-x'"], false)).toContain("script-src 'self' 'sha256-x'")
})
