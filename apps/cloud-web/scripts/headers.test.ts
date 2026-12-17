import { expect, test } from "bun:test"
import { csp, inlineScriptHashes } from "./headers"

test("hashes inline scripts only", () => {
  const html = `<script src="/a.js"></script><script>alert(1)</script><script async="">x()</script>`
  const hashes = inlineScriptHashes(html)
  expect(hashes).toHaveLength(2)
  expect(hashes[0]).toMatch(/^'sha256-[A-Za-z0-9+/=]+'$/)
})

test("no third-party script or frame origins", () => {
  expect(csp([])).not.toContain("challenges.cloudflare.com")
  expect(csp([])).toContain("frame-src 'none'")
  expect(csp(["'sha256-x'"])).toContain("script-src 'self' 'sha256-x'")
})
