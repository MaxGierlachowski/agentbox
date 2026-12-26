import { expect, type Page, test } from "@playwright/test"
import {
  completeMockLogto,
  expectNoAxeViolations,
  holdForward,
  saveBox,
  shot,
  signUp,
  startTrial,
  uniqueName,
} from "./helpers"

test.describe.configure({ mode: "serial" })

/** `JOURNEY=1 bun run test:e2e` runs the same flow with the new journey. */
const journey = process.env.JOURNEY === "1"
const RUNNING = journey ? "Ready for setup" : "Running"

test("signed out visitors land on /login", async ({ page }) => {
  await page.goto("/")
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible()
})

test("signup through Logto, box, trial, build, panel, account", async ({ page }) => {
  // Cloud 2: create account
  await holdForward(page)
  await page.goto("/signup")
  await shot(page, "cloud-2-signup.png")
  await page.unroute("**/api/auth/session")
  const { email } = await signUp(page)

  // Cloud 3: configure; billing is not configured in dev, so checkout is disabled with a notice
  await expect(page.getByRole("heading", { name: "Configure your box" })).toBeVisible()
  await expect(page.getByText("Billing is not set up on this server yet")).toBeVisible()
  await expect(page.getByRole("button", { name: "Continue to secure checkout" })).toBeDisabled()
  const trialEnd = new Date(Date.now() + 7 * 86_400_000).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
  })
  await expect(page.getByText(trialEnd)).toBeVisible()

  // Invalid and reserved names
  const name = page.getByLabel("Name", { exact: true })
  await name.fill("-x")
  await expect(page.getByText("Use 3 to 32 characters")).toBeVisible()
  await expect(name).toHaveAttribute("aria-invalid", "true")
  await name.fill("admin")
  await expect(page.getByText("Not available", { exact: true })).toBeVisible()

  await name.fill("studio")
  await expect(page.getByText("Available", { exact: true })).toBeVisible()
  await shot(page, "cloud-3-new.png")
  const box = await saveBox(page, uniqueName("studio"))

  // Inputs are restored from ?box= (returning from a cancelled checkout)
  await page.reload()
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue(box.name)
  await expect(page.getByText("Your box is saved")).toBeVisible()

  // The panel shows the box waiting for its trial
  await page.goto("/boxes")
  await expect(page.getByRole("heading", { name: box.name })).toBeVisible()
  await expect(page.getByText("Not started")).toBeVisible()

  // Stand in for Stripe: the subscription becomes trialing, the reconciler builds the box
  startTrial(box.boxId)
  await page.goto("/")
  await expect(page).toHaveURL(/\/boxes\/provisioning\?id=/)
  await expect(page.getByRole("heading", { level: 1, name: /Building/ })).toBeVisible()
  await expect(page.getByText("What is happening")).toBeVisible()
  await page.waitForTimeout(4_000)
  await shot(page, "cloud-4-provisioning.png")

  // Ready: the setup starts right here (off in development, where a box cannot be opened)
  await expect(page.getByRole("heading", { name: /^Ready/ })).toBeVisible({ timeout: 120_000 })
  await expect(page).toHaveTitle(`Ready · ${box.name}`)
  if (journey) await meetAce(page, box.name)
  else await expect(page.getByRole("button", { name: "Start setup" })).toBeVisible()

  // Cloud 5: the panel
  await page.getByRole("link", { name: "Go to your boxes" }).click()
  await expect(page).toHaveTitle(/^Boxes|^Your boxes/)
  const card = page.getByRole("article", { name: box.name })
  await expect(card.getByText(RUNNING)).toBeVisible()
  await expect(page.getByText(/days? left/)).toBeVisible()
  await expect(card.getByText("Box linked to your account")).toBeVisible()
  await shot(page, "cloud-5-boxes.png")

  // "Finish setup" is the main action: with the journey a link to the introduction
  await expect(card.getByRole(journey ? "link" : "button", { name: "Finish setup" })).toBeVisible()

  // Go back to a backup: same box, running again after a moment
  await card.getByRole("button", { name: "Backups" }).click()
  const backups = page.getByRole("dialog")
  const restore = backups.getByRole("button", {
    name: journey ? "Restore" : "Restore this backup",
    exact: true,
  })
  await expect(restore).toBeDisabled()
  await backups.getByRole("radio").first().check()
  await expect(backups).toContainText("are lost")
  await backups.getByLabel("Type the box name to confirm").fill(box.name)
  await expectNoAxeViolations(page)
  await shot(page, "backups.png")
  await restore.click()
  await expect(page.getByText(`${box.name} is being restored.`)).toBeVisible()
  await expect(card.getByText(RUNNING)).toBeVisible({ timeout: 60_000 })

  // Off and on again
  await card.getByRole("button", { name: "Restart box" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Restart box" }).click()
  await expect(card.getByText("Your box is restarting.")).toBeVisible()
  await expect(card.getByText("Your box is restarting.")).toBeHidden({ timeout: 60_000 })
  await expect(card.getByText(RUNNING)).toBeVisible({ timeout: 60_000 })

  // Stop (says what it means first), then delete with the typed name
  await card.getByRole("button", { name: "Stop box" }).click()
  const stop = page.getByRole("dialog")
  await expect(stop).toContainText("so does the subscription")
  await stop.getByRole("button", { name: "Stop box" }).click()
  await expect(card.getByText(/Stopping|Stopped/)).toBeVisible()
  await card.getByRole("button", { name: "Delete box" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("Your trial ends now and you are not charged.")
  const confirm = dialog.getByRole("button", { name: "Delete box" })
  await expect(confirm).toBeDisabled()
  await dialog.getByLabel("Type the box name to confirm").fill(box.name)
  await confirm.click()
  await expect(dialog).toBeHidden()
  await expect(page.getByText(`${box.name} is being deleted.`)).toBeVisible()
  await expect(card).toBeHidden()
  await expect(page.getByRole("heading", { name: "No box yet" })).toBeVisible()

  // Billing and account
  await page.getByRole("link", { name: "Billing", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Billing", level: 1 })).toBeVisible()
  await expect(page.getByText("No active subscription")).toBeVisible()
  await page.getByRole("link", { name: "Account", exact: true }).click()
  await expect(
    page.getByRole("heading", { name: journey ? "Sign in" : "Security", exact: true }),
  ).toBeVisible()
  await expect(
    page.getByRole("link", { name: journey ? "Manage" : "Manage sign in", exact: true }),
  ).toHaveAttribute(
    "href",
    /\/__mock-logto\/account\?redirect=http%3A%2F%2Flocalhost%3A\d+%2Faccount$/,
  )
  await expect(page.getByText("This browser")).toBeVisible()
  await page.getByLabel("Name").fill("Ada King")
  await page.getByRole("button", { name: "Save" }).click()
  await expect(page.getByText("Name saved.")).toBeVisible()

  // Sign out (ends the Logto session too, back on /login), then sign in again
  await page.getByRole("button", { name: "Sign out", exact: true }).click()
  await expect(page).toHaveURL(/\/login$/)
  await page.getByRole("link", { name: "Continue to sign in" }).click()
  await completeMockLogto(page, email)
  // The only box was deleted, so the next step is a new box.
  await expect(page).toHaveURL(/\/new$/)
  await expect(page.getByLabel("Name", { exact: true })).toBeVisible()
})

/** The introduction, then the wait. A development box cannot be opened, so it ends there. */
async function meetAce(page: Page, name: string) {
  await page.getByRole("link", { name: "Meet Ace" }).click()
  await page.getByRole("button", { name: "Skip" }).click()
  await expect(page.getByRole("heading", { name: "Ace is moving in" })).toBeVisible()
  await expect(page.getByText("Connected to your account")).toBeVisible()
  await page.goBack()
  await expect(page.getByRole("heading", { name: `Ready: ${name}` })).toBeVisible()
  await expect(page.getByRole("link", { name: "Go to Ace" })).toBeVisible()
}

test("sign in errors from the callback show on /login", async ({ page }) => {
  await page.goto("/login?error=expired")
  await expect(page.getByRole("alert").filter({ hasText: /\w/ })).toContainText(
    "This sign in took too long",
  )
})

test("canceling at Logto comes back to /login with a note", async ({ page }) => {
  await page.goto("/login")
  await page.getByRole("link", { name: "Continue to sign in" }).click()
  await expect(page).toHaveURL(/\/__mock-logto\/oidc\/auth\?/)
  const cancel = new URL(page.url())
  cancel.searchParams.set("mock_error", "access_denied")
  await page.goto(cancel.toString())
  await expect(page).toHaveURL(/\/login\?error=denied$/)
  await expect(page.getByRole("alert").filter({ hasText: /\w/ })).toContainText(
    "Sign in was canceled",
  )
})

test("without Logto the sign in pages say sign in is being set up", async ({ page }) => {
  await page.route("**/api/config", async (r) => {
    const res = await r.fetch()
    await r.fulfill({ response: res, json: { ...(await res.json()), authConfigured: false } })
  })
  for (const [path, label] of [
    ["/login", "Continue to sign in"],
    ["/signup", "Create account"],
  ] as const) {
    await page.goto(path)
    await expect(page.getByRole("alert").filter({ hasText: /\w/ })).toContainText(
      "Sign in is being set up",
    )
    await expect(page.getByRole("button", { name: label })).toBeDisabled()
  }
})

test("unknown pages show the 404 page", async ({ page }) => {
  const res = await page.goto("/does-not-exist")
  expect(res?.status()).toBe(404)
  await expect(page.getByRole("heading", { name: "This page does not exist" })).toBeVisible()
})
