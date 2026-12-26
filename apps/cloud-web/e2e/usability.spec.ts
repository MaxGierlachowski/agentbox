import { expect, test } from "@playwright/test"
import { freshContext, holdForward, saveBox, signUp, startTrial, uniqueName } from "./helpers"

/** Regression tests for the usability review (QA pass, cloud-saas.md §5). */

test.describe.configure({ mode: "serial" })

test("signup: one clear action that opens the sign up screen and keeps next", async ({ page }) => {
  await holdForward(page)
  await page.goto("/signup")
  await expect(page.getByRole("link", { name: "Create account" })).toHaveAttribute(
    "href",
    "/api/auth/sign-in?mode=signUp",
  )
  await page.goto("/login?next=%2Fbilling")
  await expect(page.getByRole("link", { name: "Continue to sign in" })).toHaveAttribute(
    "href",
    "/api/auth/sign-in?mode=signIn&next=%2Fbilling",
  )
})

test("signup leads straight to the form, and signed in visitors skip both pages", async ({
  page,
}) => {
  await freshContext(page.context())
  await page.goto("/signup")
  await expect(page).toHaveURL(/\/__mock-logto\/oidc\/auth\?/)
  await signUp(page)
  for (const path of ["/login?next=%2Fbilling", "/signup?next=%2Fbilling"]) {
    await page.goto(path)
    await expect(page).toHaveURL(/\/billing$/)
  }
  // Never to another site.
  for (const next of [
    "//example.com",
    "/\t/example.com",
    "/\n/example.com",
    "/x/..//example.com",
  ]) {
    await page.goto(`/login?next=${encodeURIComponent(next)}`)
    await expect(page).toHaveURL(/^http:\/\/localhost:\d+\/new$/)
  }
})

test("a new order starts with a free name and can change its country", async ({ page }) => {
  await signUp(page)
  const name = page.getByLabel("Name", { exact: true })
  await expect(name).toHaveValue(/^[a-z]+-[a-z]+(-\d)?$/)
  await expect(page.getByText("Available", { exact: true })).toBeVisible()
  await expect(page.getByText("Germany", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Change location" }).click()
  await page.getByText("Finland", { exact: true }).click()
  await page.getByRole("button", { name: "Save box for later" }).click()
  await expect(page.getByText("Your box is saved")).toBeVisible()
  await expect(page.getByText("Finland", { exact: true })).toBeVisible()
  // The open order continues instead of a second form that would rename its box.
  await page.goto("/new")
  await expect(page).toHaveURL(/\/new\?box=/)
})

test("focus follows navigation and saving; network failures read as such", async ({ page }) => {
  await signUp(page)
  // After the client side navigation to /new, focus starts at the page heading.
  await expect(page.getByRole("heading", { level: 1, name: "Configure your box" })).toBeFocused()

  const name = page.getByLabel("Name", { exact: true })
  // The name check cannot reach the server: no endless "Checking", but a reason and a retry.
  await page.route("**/api/rpc/boxes/checkName**", (r) => r.abort())
  await name.fill(uniqueName("offline"))
  await expect(page.getByText("We could not check this name")).toBeVisible()
  await page.unroute("**/api/rpc/boxes/checkName**")
  await page.getByRole("button", { name: "Check again" }).click()
  await expect(page.getByText("Available", { exact: true })).toBeVisible()

  // An empty name says what is missing.
  await name.fill("")
  await page.getByRole("button", { name: "Save box for later" }).click()
  await expect(page.getByText("Enter a name for your box.")).toBeVisible()
  await name.fill(uniqueName("offline"))
  await expect(page.getByText("Available", { exact: true })).toBeVisible()

  // Saving fails on the network: readable copy instead of "Failed to fetch".
  await page.route("**/api/rpc/boxes/create**", (r) => r.abort())
  await page.getByRole("button", { name: "Save box for later" }).click()
  await expect(
    page.getByRole("alert").filter({ hasText: "Agentbox Cloud cannot be reached" }),
  ).toHaveText("Agentbox Cloud cannot be reached. Check your connection and try again.")
  await expect(page.getByText("Failed to fetch")).toHaveCount(0)
  await page.unroute("**/api/rpc/boxes/create**")

  // A double click saves once, and focus lands on the confirmation.
  let creates = 0
  page.on("request", (r) => {
    if (r.url().includes("/boxes/create")) creates++
  })
  await page.getByRole("button", { name: "Save box for later" }).dblclick()
  await expect(page).toHaveURL(/\/new\?box=/)
  await expect(page.getByText("Your box is saved")).toBeFocused()
  expect(creates).toBe(1)
})

test("trial: banner space is reserved, New box says why it is off, security links out", async ({
  page,
}) => {
  await signUp(page)
  const { boxId } = await saveBox(page)
  startTrial(boxId)
  await page.goto("/boxes")
  await expect(page.getByText(/days? left/)).toBeVisible()

  // During the trial a second box is not possible: the button is off and says why.
  const newBox = page.getByRole("button", { name: "New box" })
  await expect(newBox).toBeDisabled()
  await expect(newBox).toHaveAccessibleDescription(/^Available after the trial, from \w/)
  await page.goto("/new")
  await expect(page.getByText("You cannot add another box right now.")).toBeVisible()
  await page.getByRole("link", { name: "Go to your boxes" }).click()
  await expect(page).toHaveURL(/\/boxes$/)

  // Reload with a slow /me: the banner's slot is already there before the data arrives, so the
  // heading does not move when the banner renders.
  await page.route("**/api/rpc/me**", async (r) => {
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    await r.continue()
  })
  await page.reload()
  const heading = page.getByRole("heading", { level: 1, name: "Your boxes" })
  await expect(heading).toBeVisible()
  const before = (await heading.boundingBox())?.y
  await expect(page.getByText(/days? left/)).toBeVisible()
  const after = (await heading.boundingBox())?.y
  expect(after).toBe(before)
  await page.unroute("**/api/rpc/me**")

  // Passkeys, password and two-factor live in the Agentbox account (Logto), one link away.
  await page.getByRole("link", { name: "Account", exact: true }).click()
  await expect(page.getByRole("heading", { level: 1, name: "Account" })).toBeFocused()
  await expect(
    page.getByText("Password, passkeys and two-factor are managed in your Agentbox account."),
  ).toBeVisible()
  await expect(page.getByRole("button", { name: /Remove passkey/ })).toHaveCount(0)
})

test("an expired session during an action leads to sign in with a note", async ({ page }) => {
  await signUp(page)
  await page.getByLabel("Name", { exact: true }).fill(uniqueName("expired"))
  await expect(page.getByText("Available", { exact: true })).toBeVisible()
  await page.context().clearCookies()
  await page.getByRole("button", { name: "Save box for later" }).click()
  await expect(page).toHaveURL(/\/login\?expired=1&next=%2Fnew$/)
  await expect(
    page.getByText("You are signed out. Sign in to continue where you left off."),
  ).toBeVisible()
})

test("panel links: Website goes to the landing page, Support is a mail link", async ({ page }) => {
  await signUp(page)
  await page.goto("/billing")
  await expect(page.getByRole("link", { name: "Website" })).toHaveAttribute(
    "href",
    "https://agentbox.mxgi.io",
  )
  await expect(page.getByRole("link", { name: "Support" })).toHaveAttribute("href", /^mailto:.+@.+/)
})
