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
  const claim = page.getByRole("button", { name: "Claim and go on" })
  await page.getByLabel("Password", { exact: true }).fill("short")
  await expect(page.getByText("Use 12 or more characters.")).toBeVisible()
  await expect(claim).toBeDisabled()
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD)
  await expect(page.getByText(/^Strong|^Very strong/)).toBeVisible()
  await claim.click()

  // Optional: a domain to sign in from anywhere. It says what is still missing.
  await expect(page).toHaveURL(/\/away\/$/)
  const domain = page.getByLabel(/^Your domain/)
  const check = page.getByRole("button", { name: "Save and check" })
  await expect(check).toBeDisabled()
  await domain.fill("not a domain")
  await check.click()
  await expect(page.getByText("Enter a domain such as box.example.org.")).toBeVisible()
  const missing = {
    name: /no address for this name/,
    unreachable: /Nothing answers/,
    certificate: /certificate is not valid/,
    other: /Something else answers/,
  }
  for (const [host, text] of Object.entries(missing)) {
    await domain.fill(`${host}.example.org`)
    await check.click()
    await expect(page.getByText(text)).toBeVisible()
  }
  await domain.fill("https://box.example.org/")
  await check.click()
  await expect(page.getByText(/enter box.example.org as server/)).toBeVisible()
  await page.reload()
  await expect(domain).toHaveValue("box.example.org")
  await page.getByRole("button", { name: "How to lead the domain" }).click()
  await expect(page.getByText(/^service: http/)).toBeVisible()
  // Without it the box would see its own address, not the domain, and open all of itself there.
  await expect(page.getByText(/header_up Host \{hostport\}/)).toBeVisible()

  // An own relay is saved only when it lets the box in.
  await page.getByRole("button", { name: "Use a relay of your own" }).click()
  await page.getByLabel("Address of the relay").fill("https://refused.example.com")
  await check.last().click()
  await expect(page.getByText(/does not let your box in/)).toBeVisible()
  await page.getByLabel("Address of the relay").fill("https://relay.example.com")
  await page.getByLabel("Access key").fill("s3cret")
  await check.last().click()
  await expect(page.getByText("Saved. This box now uses your relay.")).toBeVisible()
  await page.getByRole("button", { name: "Use the public relay" }).click()
  await expect(page.getByText("Saved. This box now uses the public relay.")).toBeVisible()

  await page.getByRole("link", { name: "Go on to Ace" }).click()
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
