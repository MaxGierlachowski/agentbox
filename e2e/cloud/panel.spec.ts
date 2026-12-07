import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { expect, type Page, test } from "@playwright/test"
import type { BillingStatus } from "@workspace/cloud-contract"

const SHOTS = join(import.meta.dirname, "screenshots")
mkdirSync(SHOTS, { recursive: true })

async function shot(page: Page, name: string) {
  await page.waitForTimeout(250)
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true })
}

/** Answers one oRPC procedure in the browser, as the api would (`{ json }`). */
async function stubRpc(page: Page, path: string, json: unknown, onCall?: (body: unknown) => void) {
  await page.route(new RegExp(`/api/rpc/${path}(\\?|$)`), (route) => {
    onCall?.(route.request().postDataJSON())
    return route.fulfill({ json: { json } })
  })
}

/** Pages outside the panel (GitHub, Stripe, a box behind the edge) answer with a marker. */
async function stubExternal(page: Page, url: RegExp, text: string) {
  await page.route(url, (route) =>
    route.fulfill({ contentType: "text/html", body: `<h1>${text}</h1>` }),
  )
}

const signIn = (page: Page) => page.goto("/api/dev/login")
const card = (page: Page, name: string) => page.getByTestId("box-card").filter({ hasText: name })
const badge = (page: Page, name: string, label: string) =>
  card(page, name).locator("[data-status]", { hasText: label })

const billing = (over: Partial<BillingStatus>): BillingStatus => ({
  subscription: null,
  trialEndsAt: null,
  boxQuota: 3,
  boxesUsed: 0,
  ...over,
})

test("signed out: sign in with a magic link or GitHub", async ({ page }) => {
  await page.goto("/")
  await expect(page).toHaveURL(/\/sign-in\/$/)
  await expect(page.getByRole("heading", { name: "Sign in to agentbox Hosted" })).toBeVisible()
  await shot(page, "01-sign-in")

  // GitHub is a plain redirect route of the api (C2).
  await stubExternal(page, /\/api\/auth\/github\/start$/, "GitHub")
  await page.getByRole("button", { name: "Continue with GitHub" }).click()
  await expect(page).toHaveURL(/\/api\/auth\/github\/start$/)

  // The magic link request (C2) is stubbed: the panel only needs ok.
  let requested: unknown
  await page.goto("/sign-in/")
  await stubRpc(page, "auth/requestLink", { ok: true }, (body) => {
    requested = body
  })
  await page.getByLabel("Email").fill("ada@example.org")
  await page.getByRole("button", { name: "Email me a sign-in link" }).click()
  await expect(page).toHaveURL(/\/check-email\/\?email=ada%40example\.org$/)
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible()
  await expect(page.getByText("ada@example.org")).toBeVisible()
  expect(requested).toEqual({ json: { email: "ada@example.org" } })
  await shot(page, "02-check-email")

  // A failed link lands back on the sign-in page with ?error.
  await page.goto("/sign-in/?error=expired")
  await expect(page.getByText(/The link may have expired/)).toBeVisible()
})

test("sign-in carries next through both flows, only as a path on this site", async ({ page }) => {
  // The edge's login hop sends signed-out users here with the hop as `next`.
  await page.goto("/api/edge/authorize?box=abc123&next=%2Fhermes%2F")
  await expect(page).toHaveURL(/\/sign-in\/\?next=%2Fapi%2Fedge%2Fauthorize%3Fbox%3Dabc123/)
  await expect(page.getByRole("heading", { name: "Sign in to agentbox Hosted" })).toBeVisible()
  const hop = "/api/edge/authorize?box=abc123&next=%2Fhermes%2F"

  let requested: unknown
  await stubRpc(page, "auth/requestLink", { ok: true }, (body) => {
    requested = body
  })
  await page.getByLabel("Email").fill("ada@example.org")
  await page.getByRole("button", { name: "Email me a sign-in link" }).click()
  await expect(page).toHaveURL(/\/check-email\//)
  expect(requested).toEqual({ json: { email: "ada@example.org", next: hop } })

  await stubExternal(page, /\/api\/auth\/github\/start/, "GitHub")
  await page.goto(`/sign-in/?next=${encodeURIComponent(hop)}`)
  await page.getByRole("button", { name: "Continue with GitHub" }).click()
  await expect(page).toHaveURL(`/api/auth/github/start?next=${encodeURIComponent(hop)}`)

  // Another origin is dropped, not followed.
  await page.goto(`/sign-in/?next=${encodeURIComponent("//evil.example/x")}`)
  await page.getByRole("button", { name: "Continue with GitHub" }).click()
  await expect(page).toHaveURL(/\/api\/auth\/github\/start$/)

  // A panel page the session ran out on comes back after sign-in.
  await page.goto("/billing/")
  await expect(page).toHaveURL(/\/sign-in\/\?next=%2Fbilling%2F$/)
  await signIn(page)
  await page.goto("/sign-in/?next=%2Fbilling%2F")
  await expect(page).toHaveURL(/\/billing\/$/)
  await expect(page.getByRole("heading", { name: "Billing" })).toBeVisible()
})

test("create a box, watch it come up, open, stop, start and delete it", async ({ page }) => {
  await signIn(page)
  await expect(page.getByRole("heading", { name: "Your boxes" })).toBeVisible()
  await expect(page.getByText("No boxes yet")).toBeVisible()
  await expect(page.getByTestId("trial-callout")).toBeVisible()
  await shot(page, "03-boxes-empty")

  await page.getByRole("button", { name: "New box" }).click()
  const dialog = page.getByRole("dialog", { name: "New box" })
  await dialog.getByLabel("Name").fill("Research")
  await dialog.getByText("Helsinki").click()
  await expect(dialog.getByRole("radio", { name: /Helsinki/ })).toBeChecked()
  await shot(page, "04-create-dialog")
  await dialog.getByRole("button", { name: "Create box" }).click()
  await expect(dialog).toBeHidden()

  // Provisioning: progress steps until the fake box reports back.
  await expect(card(page, "Research")).toContainText("Helsinki, Finland")
  await expect(badge(page, "Research", "Setting up")).toBeVisible()
  await expect(card(page, "Research").getByRole("list", { name: "Progress" })).toBeVisible()
  await shot(page, "05-box-provisioning")
  await expect(badge(page, "Research", "Ready")).toBeVisible({ timeout: 90_000 })
  await expect(card(page, "Research").getByText("Finish setup:")).toBeVisible()
  await shot(page, "06-box-ready")

  // Open goes to the box behind the edge.
  await stubExternal(page, /^https:\/\/[a-z0-9-]+\.box\.localhost\//, "Box onboarding")
  await card(page, "Research").getByRole("button", { name: "Open box" }).click()
  await expect(page).toHaveURL(/^https:\/\/[a-z0-9-]+\.box\.localhost\/$/)
  await expect(page.getByRole("heading", { name: "Box onboarding" })).toBeVisible()

  await page.goto("/")
  await card(page, "Research").getByRole("button", { name: "Stop" }).click()
  await expect(badge(page, "Research", "Stopped")).toBeVisible({ timeout: 60_000 })
  await expect(card(page, "Research").getByRole("button", { name: "Open box" })).toBeHidden()
  await card(page, "Research").getByRole("button", { name: "Start" }).click()
  await expect(badge(page, "Research", "Ready")).toBeVisible({ timeout: 60_000 })

  await card(page, "Research").getByRole("button", { name: "Delete Research" }).click()
  const confirm = page.getByRole("alertdialog", { name: "Delete Research?" })
  await expect(confirm).toContainText("cannot be undone")
  await confirm.getByRole("button", { name: "Delete box" }).click()
  await expect(card(page, "Research")).toBeHidden({ timeout: 60_000 })
  await expect(page.getByText("No boxes yet")).toBeVisible()
})

test("billing: trial checkout, portal and the past due and suspended banners", async ({ page }) => {
  await signIn(page)
  await page.getByRole("link", { name: "Billing" }).click()
  await expect(page.getByRole("heading", { name: "Billing" })).toBeVisible()
  await expect(page.getByText("No subscription yet")).toBeVisible()
  await shot(page, "07-billing-no-subscription")

  // Checkout and Portal are C4; the panel only follows the URL it gets.
  await stubRpc(page, "billing/checkout", { url: "https://checkout.stripe.com/c/pay/cs_test" })
  await stubExternal(page, /^https:\/\/checkout\.stripe\.com\//, "Stripe Checkout")
  await page.getByRole("button", { name: "Start 7-day trial" }).click()
  await expect(page).toHaveURL("https://checkout.stripe.com/c/pay/cs_test")

  await stubRpc(
    page,
    "billing/status",
    billing({ subscription: "trialing", trialEndsAt: "2026-12-14T12:00:00.000Z", boxQuota: 1 }),
  )
  await stubRpc(page, "billing/portal", { url: "https://billing.stripe.com/p/session/test" })
  await stubExternal(page, /^https:\/\/billing\.stripe\.com\//, "Stripe Portal")
  await page.goto("/billing/")
  await expect(page.locator("[data-status]", { hasText: "Trial" })).toBeVisible()
  await expect(page.getByText("14 December 2026")).toBeVisible()
  await shot(page, "08-billing-trial")
  await page.getByRole("button", { name: "Manage billing" }).click()
  await expect(page).toHaveURL("https://billing.stripe.com/p/session/test")

  await page.unroute(/\/api\/rpc\/billing\/status(\?|$)/)
  await stubRpc(page, "billing/status", billing({ subscription: "past_due" }))
  await page.goto("/")
  await expect(page.getByTestId("billing-banner")).toContainText("Your last payment failed")
  await expect(page.getByTestId("trial-callout")).toBeHidden()
  await shot(page, "09-banner-past-due")

  await page.unroute(/\/api\/rpc\/billing\/status(\?|$)/)
  await stubRpc(page, "billing/status", billing({ subscription: "suspended" }))
  await page.goto("/account/")
  await expect(page.getByTestId("billing-banner")).toContainText("Your boxes are stopped")
  await page.getByTestId("billing-banner").getByRole("button", { name: "Update payment" }).click()
  await expect(page).toHaveURL("https://billing.stripe.com/p/session/test")
})

test("account shows the email and signs out", async ({ page }) => {
  await signIn(page)
  await page.getByRole("link", { name: "Account" }).click()
  await expect(page.getByRole("main").getByText("dev@agentbox.localhost")).toBeVisible()
  await shot(page, "10-account")
  await page.getByRole("button", { name: "Sign out" }).click()
  await expect(page).toHaveURL(/\/sign-in\/$/)
  await page.goto("/")
  await expect(page).toHaveURL(/\/sign-in\/$/)
})
