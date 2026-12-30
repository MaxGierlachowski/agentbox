import { expect, type Page, test } from "@playwright/test"
import { reset, signIn, signInAs } from "./sign-in"

const appDown = (page: Page) => page.route("**/hermes/**", (r) => r.fulfill({ status: 502 }))

test("while Agentbox is down every address leads to the repair page", async ({ page }) => {
  await reset(page, "onboarded")
  await appDown(page)
  await signIn(page)
  await expect(page).toHaveURL(/\/repair\/$/)
  await expect(
    page.getByRole("heading", { name: "Agentbox does not start right now" }),
  ).toBeVisible()
  await expect(page.getByText("sudo agentbox up")).toBeVisible()
  await expect(page.locator("body")).not.toContainText(/hermes|Agentbox account/i)
  await expect(page.getByText("Your AI assistant")).toBeVisible()
  await expect(page.getByText("Disk 81% full")).toBeVisible()

  const download = page.waitForEvent("download")
  await page.getByRole("link", { name: "Download" }).click()
  expect((await download).suggestedFilename()).toMatch(/\.gz$/)

  await page.goto("/settings/#ai")
  await expect(page).toHaveURL(/\/repair\/$/)

  // It notices by itself that Agentbox is back.
  await page.unroute("**/hermes/**")
  await page.getByRole("link", { name: "Open Agentbox" }).click()
  await expect(page).toHaveURL(/\/hermes\/$/)
})

test("on Agentbox Cloud it leads to the account, where the box can be restarted", async ({
  page,
}) => {
  await reset(page, "onboarded", { cloudOwner: true })
  await appDown(page)
  await signInAs(page)
  await page.goto("/")
  await expect(page.getByRole("link", { name: "Open your Agentbox account" })).toBeVisible()
  await expect(page.getByText("sudo agentbox up")).toHaveCount(0)
})

test("a check that fails can be tried again; signing out ends the session", async ({ page }) => {
  await reset(page, "onboarded")
  await signIn(page)
  await page.route("**/api/rpc/system/services", (r) => r.fulfill({ status: 503, body: "" }))
  await page.goto("/repair/")
  const error = page.getByTestId("error-state")
  await expect(error).toContainText("Could not check the parts of the box", { timeout: 30_000 })
  await page.unroute("**/api/rpc/system/services")
  await error.getByRole("button", { name: "Retry" }).click()
  await expect(page.getByText("Your AI assistant")).toBeVisible()

  await page.getByRole("button", { name: "Sign out" }).click()
  await expect(page).toHaveURL(/\/login\/$/)
  await page.goto("/repair/")
  await expect(page).toHaveURL(/\/login\/\?next=%2Frepair%2F$/)
})
