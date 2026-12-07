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

/** The body the panel posts to a procedure, without stubbing it. */
const bodyOf = async (page: Page, path: string, act: () => Promise<unknown>) => {
  const [req] = await Promise.all([page.waitForRequest(`**/api/rpc/${path}`), act()])
  return req.postDataJSON() as unknown
}

const signIn = (page: Page) => page.goto("/api/dev/login")
const card = (page: Page, name: string) => page.getByTestId("box-card").filter({ hasText: name })
const badge = (page: Page, name: string, label: string) =>
  card(page, name).locator("[data-status]", { hasText: label })
const heading = (page: Page, name: string) => page.getByRole("heading", { name })

const billing = (over: Partial<BillingStatus>): BillingStatus => ({
  subscription: null,
  trialEndsAt: null,
  currentPeriodEnd: null,
  canRunBoxes: false,
  trialAvailable: true,
  suspendsAt: null,
  deletesAt: null,
  boxQuota: 0,
  boxesUsed: 0,
  ...over,
})

test("signed out: magic link request, GitHub, sign-in errors", async ({ page }) => {
  await page.goto("/")
  await expect(page).toHaveURL(/\/sign-in\/$/)
  await expect(heading(page, "Sign in to agentbox Hosted")).toBeVisible()
  await shot(page, "01-sign-in")

  // The real api mails the link (on stdout in dev).
  await page.getByLabel("Email").fill("ada@example.org")
  const sent = await bodyOf(page, "auth/requestLink", () =>
    page.getByRole("button", { name: "Email me a sign-in link" }).click(),
  )
  expect(sent).toEqual({ json: { email: "ada@example.org" } })
  await expect(page).toHaveURL(/\/check-email\/\?email=ada%40example\.org$/)
  await expect(heading(page, "Check your email")).toBeVisible()
  await expect(page.getByText("ada@example.org")).toBeVisible()
  await shot(page, "02-check-email")

  // Without a GitHub app the api answers github_unavailable; the panel says so on sign-in.
  await page.goto("/sign-in/")
  await page.getByRole("button", { name: "Continue with GitHub" }).click()
  await expect(page).toHaveURL(/\/sign-in\/\?auth_error=github_unavailable$/)
  await expect(page.getByText("GitHub sign-in is not available right now")).toBeVisible()
  await page.goto("/?auth_error=github_conflict")
  await expect(page).toHaveURL(/\/sign-in\/\?auth_error=github_conflict$/)
  await expect(page.getByText(/linked to a different account/)).toBeVisible()
})

test("the mailed link signs in only after Continue", async ({ page }) => {
  // A used or unknown token: the real api refuses it.
  await page.goto("/sign-in/confirm/?token=not-a-token&next=%2Fbilling%2F")
  await expect(heading(page, "Sign in to agentbox Hosted")).toBeVisible()
  await shot(page, "03-confirm-link")
  await page.getByRole("button", { name: "Continue" }).click()
  await expect(page.getByText("That sign-in link is used up or has expired.")).toBeVisible()
  await expect(page.getByRole("link", { name: "Request a new link" })).toHaveAttribute(
    "href",
    "/sign-in/?next=%2Fbilling%2F",
  )

  // A good one: the page posts token and next, then goes where the api says.
  await signIn(page)
  let posted: unknown
  await stubRpc(page, "auth/consumeLink", { next: "/billing/" }, (body) => {
    posted = body
  })
  await page.goto("/sign-in/confirm/?token=tok123&next=%2Fbilling%2F")
  await page.getByRole("button", { name: "Continue" }).click()
  await expect(page).toHaveURL(/\/billing\/$/)
  expect(posted).toEqual({ json: { token: "tok123", next: "/billing/" } })
})

test("sign-in carries next through both flows, only as a path on this site", async ({ page }) => {
  // The edge's login hop sends signed-out users here with the hop as `next`.
  await page.goto("/api/edge/authorize?box=abc123&next=%2Fhermes%2F")
  await expect(page).toHaveURL(/\/sign-in\/\?next=%2Fapi%2Fedge%2Fauthorize%3Fbox%3Dabc123/)
  await expect(heading(page, "Sign in to agentbox Hosted")).toBeVisible()
  const hop = "/api/edge/authorize?box=abc123&next=%2Fhermes%2F"

  await page.getByLabel("Email").fill("ada@example.org")
  const sent = await bodyOf(page, "auth/requestLink", () =>
    page.getByRole("button", { name: "Email me a sign-in link" }).click(),
  )
  expect(sent).toEqual({ json: { email: "ada@example.org", next: hop } })

  await stubExternal(page, /\/api\/auth\/github\?/, "GitHub")
  await page.goto(`/sign-in/?next=${encodeURIComponent(hop)}`)
  await page.getByRole("button", { name: "Continue with GitHub" }).click()
  await expect(page).toHaveURL(`/api/auth/github?next=${encodeURIComponent(hop)}`)

  // Another origin is dropped, not followed.
  await page.goto(`/sign-in/?next=${encodeURIComponent("//evil.example/x")}`)
  await page.getByLabel("Email").fill("ada@example.org")
  const dropped = await bodyOf(page, "auth/requestLink", () =>
    page.getByRole("button", { name: "Email me a sign-in link" }).click(),
  )
  expect(dropped).toEqual({ json: { email: "ada@example.org" } })

  // A panel page the session ran out on comes back after sign-in.
  await page.goto("/billing/")
  await expect(page).toHaveURL(/\/sign-in\/\?next=%2Fbilling%2F$/)
  await signIn(page)
  await page.goto("/sign-in/?next=%2Fbilling%2F")
  await expect(page).toHaveURL(/\/billing\/$/)
  await expect(heading(page, "Billing")).toBeVisible()
})

test("start the trial, then create, open, stop, start and delete a box", async ({ page }) => {
  await signIn(page)
  await expect(heading(page, "Your boxes")).toBeVisible()
  await expect(page.getByText("No boxes yet")).toBeVisible()
  await expect(page.getByRole("button", { name: "New box" })).toBeDisabled()
  await shot(page, "04-boxes-no-subscription")

  // Checkout on the dev role's fake Stripe comes straight back with a trial.
  await page.getByTestId("trial-callout").getByRole("button", { name: "Start 7-day trial" }).click()
  await expect(page.getByText("You are subscribed.")).toBeVisible()
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByTestId("trial-callout")).toBeHidden()

  await page.getByRole("button", { name: "New box" }).click()
  const dialog = page.getByRole("dialog", { name: "New box" })
  await dialog.getByLabel("Name").fill("Research")
  await dialog.getByText("Helsinki").click()
  await expect(dialog.getByRole("radio", { name: /Helsinki/ })).toBeChecked()
  await shot(page, "05-create-dialog")
  await dialog.getByRole("button", { name: "Create box" }).click()
  await expect(dialog).toBeHidden()

  // Provisioning: progress steps until the fake box reports back.
  await expect(card(page, "Research")).toContainText("Helsinki, Finland")
  await expect(badge(page, "Research", "Setting up")).toBeVisible()
  await expect(card(page, "Research").getByRole("list", { name: "Progress" })).toBeVisible()
  await shot(page, "06-box-provisioning")
  await expect(badge(page, "Research", "Ready")).toBeVisible({ timeout: 90_000 })
  await expect(card(page, "Research").getByText("Finish setup:")).toBeVisible()
  // The trial allows one box.
  await expect(page.getByText("You have 1 of 1 box during the trial.")).toBeVisible()
  await expect(page.getByRole("button", { name: "New box" })).toBeDisabled()
  await shot(page, "07-box-ready")

  // Open goes to the box behind the edge.
  await stubExternal(page, /^https:\/\/[a-z0-9-]+\.box\.localhost\//, "Box onboarding")
  await card(page, "Research").getByRole("button", { name: "Open box" }).click()
  await expect(page).toHaveURL(/^https:\/\/[a-z0-9-]+\.box\.localhost\/$/)
  await expect(heading(page, "Box onboarding")).toBeVisible()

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

test("billing: checkout, portal and the past due, suspended and canceled banners", async ({
  page,
}) => {
  await signIn(page)
  // Billing states come from Stripe webhooks; the panel only shows them, so they are stubbed.
  const status = (over: Partial<BillingStatus>) =>
    page
      .unroute(/\/api\/rpc\/billing\/status(\?|$)/)
      .then(() => stubRpc(page, "billing/status", billing(over)))
  await stubRpc(page, "billing/checkout", { url: "https://checkout.stripe.com/c/pay/cs_test" })
  await stubRpc(page, "billing/portal", { url: "https://billing.stripe.com/p/session/test" })
  await stubExternal(page, /^https:\/\/checkout\.stripe\.com\//, "Stripe Checkout")
  await stubExternal(page, /^https:\/\/billing\.stripe\.com\//, "Stripe Portal")

  await status({})
  await page.goto("/billing/")
  await expect(heading(page, "Billing")).toBeVisible()
  await expect(page.getByText("No subscription yet")).toBeVisible()
  await shot(page, "08-billing-no-subscription")
  await page.getByRole("button", { name: "Start 7-day trial" }).click()
  await expect(page).toHaveURL("https://checkout.stripe.com/c/pay/cs_test")

  await status({
    subscription: "trialing",
    trialEndsAt: "2026-12-14T12:00:00.000Z",
    canRunBoxes: true,
    trialAvailable: false,
    boxQuota: 1,
  })
  await page.goto("/billing/")
  await expect(page.locator("[data-status]", { hasText: "Trial" })).toBeVisible()
  await expect(page.getByText("14 December 2026")).toBeVisible()
  await shot(page, "09-billing-trial")
  await page.getByRole("button", { name: "Manage billing" }).click()
  await expect(page).toHaveURL("https://billing.stripe.com/p/session/test")

  await status({
    subscription: "past_due",
    canRunBoxes: true,
    trialAvailable: false,
    suspendsAt: "2026-12-20T12:00:00.000Z",
    boxQuota: 3,
  })
  await page.goto("/")
  await expect(page.getByTestId("billing-banner")).toContainText("Your last payment failed")
  await expect(page.getByTestId("billing-banner")).toContainText("by 20 December 2026")
  await expect(page.getByTestId("trial-callout")).toBeHidden()
  await shot(page, "10-banner-past-due")

  await status({ subscription: "suspended", deletesAt: "2027-01-06T12:00:00.000Z" })
  await page.goto("/account/")
  await expect(page.getByTestId("billing-banner")).toContainText("Your boxes are stopped")
  await expect(page.getByTestId("billing-banner")).toContainText("deleted on 6 January 2027")
  await page.getByTestId("billing-banner").getByRole("button", { name: "Update payment" }).click()
  await expect(page).toHaveURL("https://billing.stripe.com/p/session/test")

  await status({ subscription: "canceled", trialAvailable: false })
  await page.goto("/billing/")
  await expect(page.getByTestId("billing-banner")).toContainText("Your subscription has ended")
  await page.getByRole("button", { name: "Subscribe" }).first().click()
  await expect(page).toHaveURL("https://checkout.stripe.com/c/pay/cs_test")
})

test("account shows the email and signs out", async ({ page }) => {
  await signIn(page)
  await page.getByRole("link", { name: "Account" }).click()
  await expect(page.getByRole("main").getByText("dev@agentbox.localhost")).toBeVisible()
  await shot(page, "11-account")
  await page.getByRole("button", { name: "Sign out" }).click()
  await expect(page).toHaveURL(/\/sign-in\/$/)
  await page.goto("/")
  await expect(page).toHaveURL(/\/sign-in\/$/)
})

test("an operator finds a customer, suspends with a reason and lifts it", async ({ page }) => {
  await signIn(page)
  await page.getByRole("link", { name: "Admin" }).click()
  await page.getByLabel("Email contains").fill("dev@")
  await page.getByRole("cell", { name: "dev@agentbox.localhost" }).click()
  await expect(heading(page, "dev@agentbox.localhost")).toBeVisible()

  await page.getByLabel("Reason (logged)").fill("e2e check")
  await page.getByRole("button", { name: "Suspend" }).click()
  await page.getByRole("alertdialog").getByRole("button", { name: "Suspend" }).click()
  await expect(page.getByRole("cell").getByText("suspended")).toBeVisible()
  await shot(page, "13-admin")

  await page.getByLabel("Reason (logged)").fill("e2e done")
  await page.getByRole("button", { name: "Lift suspension" }).click()
  await page.getByRole("alertdialog").getByRole("button", { name: "Lift suspension" }).click()
  await expect(page.getByRole("cell").getByText("suspended")).toHaveCount(0)
})
