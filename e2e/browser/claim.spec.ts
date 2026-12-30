import { expect, test } from "@playwright/test"
import { enterPassword, reset } from "./sign-in"

const OTP = "river-lamp-oak-mint-fold-acre"
const PASSWORD = "Tidal-Orbit-Fennel-42"

test("a new box is claimed and goes on to the chat with Ace", async ({ page }) => {
  await reset(page, "fresh")
  await page.goto("/")
  await expect(page).toHaveURL(/\/setup\/$/)

  await page.goto(`/setup/#otp=${OTP}`)
  await expect(page.getByLabel("One-time code")).toHaveValue("river lamp oak mint fold acre")
  await expect(page).toHaveURL(/\/setup\/$/) // fragment removed from the address bar
  await expect(page.locator("canvas[data-slot=ace-sphere]")).toBeVisible()
  await page.getByLabel("Your name").fill("Ada Example")
  const login = page.getByLabel("Mail address or username")
  await login.fill("ada example")
  await login.blur()
  await expect(page.getByText(/a username of 2 or more/)).toBeVisible()
  await login.fill("ada@example.org")
  const claim = page.getByRole("button", { name: "Claim and meet Ace" })
  await page.getByLabel("Password", { exact: true }).fill("short")
  await expect(page.getByText("Use 12 or more characters.")).toBeVisible()
  await expect(claim).toBeDisabled()
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD)
  await expect(page.getByText(/^Strong|^Very strong/)).toBeVisible()
  await claim.click()
  await expect(page).toHaveURL(/\/hermes\/setup$/)

  // Who opens the claim link again is told to sign in.
  await page.goto("/setup/")
  await expect(page.getByRole("heading", { name: "This box already has an owner" })).toBeVisible()
  await page.getByRole("link", { name: "Sign in" }).click()
  await expect(page).toHaveURL(/\/login\/$/)
})

test("a wrong password says so, the right one opens Agentbox", async ({ page }) => {
  await reset(page, "onboarded")
  await page.goto("/")
  await expect(page).toHaveURL(/\/login\/\?next=%2F$/)
  const wrong = page.getByText("Mail address, username or password is wrong.")
  await enterPassword(page, "ada@example.org", "wrong")
  await expect(wrong).toBeVisible()
  await enterPassword(page, "nobody@example.org")
  await expect(wrong).toBeVisible()
  await enterPassword(page)
  await expect(page).toHaveURL(/\/hermes\/$/)
})

test("after signing in only pages of the box itself open", async ({ page, baseURL }) => {
  const elsewhere = [
    "//",
    "/\t/",
    "/\n/",
    "/\r/",
    "/\\",
    "\\\\",
    "/.//",
    "/x/..//",
    "http://",
    "\thttp://",
  ]
  for (const start of elsewhere) {
    await reset(page, "onboarded")
    await page.goto(`/login/?next=${encodeURIComponent(`${start}localhost:9/x`)}`)
    await enterPassword(page)
    await expect(page, JSON.stringify(start)).toHaveURL(`${baseURL}/hermes/`)
  }

  await reset(page, "onboarded")
  await page.goto(`/login/?next=${encodeURIComponent("/hermes/settings?section=ai#top")}`)
  await enterPassword(page)
  await expect(page).toHaveURL(`${baseURL}/hermes/settings?section=ai#top`)
})
