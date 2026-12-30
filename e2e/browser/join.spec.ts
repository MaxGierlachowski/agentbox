import { expect, type Page, test } from "@playwright/test"
import { enterPassword, reset, signInAs } from "./sign-in"

const INVITE = "/join/#invite=demo-invite-for-tom"
const RESET = "/reset/#code=demo-reset-for-jonas"
const PASSWORD = "Tidal-Orbit-Fennel-42"
const passwordField = (page: Page, name = "Password") => page.getByLabel(name, { exact: true })

test.beforeEach(({ page }) => reset(page, "team"))

test("an invitation leads to an account of one's own, once", async ({ page }) => {
  await page.goto(INVITE)
  await expect(
    page.getByRole("heading", { name: "Ada Example invites you to Example Studio" }),
  ).toBeVisible()
  await expect(page.getByLabel("Your name")).toHaveValue("Tom Example")
  const login = page.getByLabel("Mail address or username")
  await expect(login).toHaveValue("tom@example.org")

  // The link survives loading the page again.
  await page.reload()
  await login.fill("mia")
  await passwordField(page).fill(PASSWORD)
  const join = page.getByRole("button", { name: "Join Example Studio" })
  await join.click()
  await expect(page.getByText(/already signs in with this/)).toBeVisible()
  await login.fill("tom")
  await join.click()
  await expect(page).toHaveURL(/\/hermes\/$/)

  await page.request.post("/auth/logout")
  await page.goto(INVITE)
  await expect(page.getByRole("heading", { name: "This link does not work" })).toBeVisible()
  await expect(page.getByText(/It was already used/)).toBeVisible()
  await page.getByRole("link", { name: "Sign in" }).click()
  await enterPassword(page, "tom", PASSWORD)
  await expect(page).toHaveURL(/\/hermes\/$/)
})

test("a box with a domain names it for other devices", async ({ page, playwright, baseURL }) => {
  const ada = await playwright.request.newContext({ baseURL })
  await ada.post("/__mock/as", { data: { person: "person_ada" } })
  const saved = await ada.post("/hermes/api/box/signin/saveDoor", {
    data: { json: { domain: "box.example.org" } },
  })
  expect(saved.ok()).toBe(true)
  await page.goto(INVITE)
  await passwordField(page).fill(PASSWORD)
  await page.getByRole("button", { name: "Join Example Studio" }).click()
  await expect(page.getByRole("heading", { name: "You are in" })).toBeVisible()
  await expect(page.getByText("box.example.org")).toBeVisible()
  await page.getByRole("link", { name: "Open Agentbox" }).click()
  await expect(page).toHaveURL(/\/hermes\/$/)
})

test("a link that does not work says why", async ({ page }) => {
  const reasons = {
    "#invite=demo-invite-expired": /It has expired/,
    "#invite=demo-invite-used": /It was already used/,
    "#invite=demo-invite-revoked": /The invitation was withdrawn/,
    "#invite=demo-invite-renewed": /There is a newer link/,
    "#invite=not-a-code-of-this-box": /does not know the link/,
    "": /This link is not complete/,
  }
  await page.goto("/login/")
  for (const [hash, reason] of Object.entries(reasons)) {
    await page.goto(`/join/${hash}`)
    await expect(page.getByText(reason), hash).toBeVisible()
  }
})

test("an invitation withdrawn while the form is open says so", async ({ page, playwright }) => {
  await page.goto(INVITE)
  await passwordField(page).fill(PASSWORD)
  const ada = await playwright.request.newContext({ baseURL: new URL(page.url()).origin })
  await ada.post("/__mock/as", { data: { person: "person_ada" } })
  await ada.post("/hermes/api/box/members/inviteRevoke", { data: { json: { id: "invite_tom" } } })
  await page.getByRole("button", { name: "Join Example Studio" }).click()
  await expect(page.getByText(/The invitation was withdrawn/)).toBeVisible()
})

test("a link from an admin sets a new password, also when opened on the wrong page", async ({
  page,
}) => {
  await page.goto(RESET.replace("/reset/#code", "/join/#invite"))
  await expect(page).toHaveURL(/\/reset\/#code=/)
  await expect(page.getByRole("heading", { name: "Hello Jonas Example" })).toBeVisible()
  await passwordField(page, "New password").fill(PASSWORD)
  await page.getByRole("button", { name: "Set new password" }).click()
  await expect(page).toHaveURL(/\/login\/$/)
  await expect(page.getByText("Password changed. Sign in with the new one.")).toBeVisible()
  // A member may not set up the box, and still gets to the board instead of the repair page.
  await enterPassword(page, "jonas@example.org", PASSWORD)
  await expect(page).toHaveURL(/\/hermes\/$/)
})

test("the owner resets the password with the code from the box", async ({ page }) => {
  await page.goto("/login/")
  await page.getByRole("link", { name: "Forgot your password?" }).click()
  await page.getByLabel("Reset code").fill("not the code")
  await passwordField(page, "New password").fill(PASSWORD)
  await page.getByRole("button", { name: "Set new password" }).click()
  await expect(page.getByText(/This code is wrong or expired/)).toBeVisible()
})

test("the repair page shows only what somebody may use", async ({ page }) => {
  await page.route("**/hermes/", (r) => r.fulfill({ status: 502 }))
  await signInAs(page, "person_mia")
  await page.goto("/repair/")
  await expect(page.getByText("Tell the owner or an admin of this box.")).toBeVisible()
  await expect(page.getByText("sudo agentbox up")).toHaveCount(0)
  await expect(page.getByRole("link", { name: "Download" })).toHaveCount(0)
  await expect(page.getByText("Parts of the box")).toHaveCount(0)
})

test("whoever loses the box's browser is told so", async ({ page }) => {
  await page.goto("/browser/")
  await expect(page.getByRole("status")).toHaveCount(0)
  await page.route("**/browser/", (r) => r.fulfill({ status: 409 }))
  await page.frames()[1]?.evaluate(() => {
    parent.postMessage({ action: "connection_state", value: "disconnected" }, "*")
  })
  await expect(page.getByText(/You may not use this browser/)).toBeVisible()
  await expect(page.locator("iframe")).toHaveCount(0)
})

test.describe("in a German browser", () => {
  test.use({ locale: "de-AT" })
  test("the pages speak German", async ({ page }) => {
    await page.goto(INVITE)
    await expect(
      page.getByRole("heading", { name: "Ada Example lädt dich zu Example Studio ein" }),
    ).toBeVisible()
    await expect(page.locator("html")).toHaveAttribute("lang", "de")
    await expect(page).toHaveTitle("Beitreten · agentbox")
    await page.goto("/login/")
    await page.getByLabel("Mail oder Benutzername").fill("ada@example.org")
    await page.getByLabel("Passwort", { exact: true }).fill("falsch")
    await page.getByRole("button", { name: "Anmelden" }).click()
    await expect(page.getByText("Mail, Benutzername oder Passwort stimmt nicht.")).toBeVisible()
    await expect(page).toHaveTitle("Anmelden · agentbox")
    await page.goto("/reset/")
    await expect(page.getByText("Führe auf der Box aus:")).toBeVisible()
  })
})
