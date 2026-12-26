import { readFileSync } from "node:fs"
import { expect, type Page, test } from "@playwright/test"
import { holdForward } from "./helpers"
import { building, mockApi, steps } from "./mock-api"

/**
 * The dev server does not apply out/_headers; Cloudflare does. Apply each page's CSP from
 * _headers here and make sure the page runs without a single violation.
 */
const headersFile = readFileSync(new URL("../out/_headers", import.meta.url), "utf8")

function cspFor(route: string) {
  const blocks = headersFile.split(/\n\n+/)
  const block = blocks.find((b) => b.split("\n")[0] === route)
  return block?.match(/Content-Security-Policy: (.*)/)?.[1]
}

/** Serves the page with its policy; the returned list fills with violations. */
async function enforce(page: Page, route: string, policy = "") {
  const violations: string[] = []
  page.on("console", (m) => {
    if (/Content Security Policy|Refused to/.test(m.text())) violations.push(m.text())
  })
  await page.route(`**${route}*`, async (r) => {
    const res = await r.fetch()
    await r.fulfill({
      response: res,
      headers: { ...res.headers(), "content-security-policy": policy },
    })
  })
  return violations
}

test("the introduction and the wait run under the CSP of /meet", async ({ page }) => {
  const policy = cspFor("/meet")
  expect(policy?.match(/script-src [^;]*/)?.[0]).not.toContain("unsafe-inline")
  const violations = await enforce(page, "/meet", policy)
  await mockApi(page, {
    id: "csp",
    journey: true,
    boxes: [building({ setup: { claimed: true, aiConnected: false, onboardingComplete: false } })],
    steps: steps(2, 1),
    see: [],
  })
  await page.goto("/meet?id=b1")
  await expect(page.getByRole("button", { name: "Let's go" })).toBeVisible()
  await page.getByRole("button", { name: "Skip" }).click()
  await expect(page.getByRole("heading", { name: "Ace is moving in" })).toBeVisible()
  expect(violations).toEqual([])
})

for (const route of ["/login", "/signup", "/boxes", "/new", "/account"]) {
  test(`CSP of ${route} allows the page and nothing else`, async ({ page }) => {
    const policy = cspFor(route)
    expect(policy).toBeTruthy()
    const violations = await enforce(page, route, policy)
    await holdForward(page)
    await page.goto(route)
    await page.waitForLoadState("networkidle")
    // Hydrated: the client rendered something interactive (or redirected to /login).
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible()
    expect(violations).toEqual([])
  })
}

test("_headers sets security headers and caches static chunks", () => {
  expect(headersFile).toContain(
    "Strict-Transport-Security: max-age=63072000; includeSubDomains; preload",
  )
  expect(headersFile).toContain("X-Frame-Options: DENY")
  expect(headersFile).toContain("X-Robots-Tag: noindex")
  expect(headersFile).toMatch(
    /\/_next\/static\/\*\n {2}Cache-Control: public, max-age=31536000, immutable/,
  )
  expect(headersFile).toContain("frame-ancestors 'none'")
})
