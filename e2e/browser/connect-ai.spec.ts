import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { expect, type Page, test } from "@playwright/test"

const MOCK = `http://127.0.0.1:${process.env.MOCK_PORT ?? 7799}`
const SHOTS = join(import.meta.dirname, "screenshots")
mkdirSync(SHOTS, { recursive: true })

const shot = async (page: Page, name: string) => {
  await page.waitForTimeout(300)
  await page.screenshot({ path: join(SHOTS, `${test.info().project.name}-ai-${name}.png`) })
}

async function open(
  page: Page,
  preset: "claimed" | "onboarded",
  next: string,
  options: object = {},
) {
  await page.request.post(`${MOCK}/__mock/reset`, { data: { preset, ...options } })
  // The provider's page, opened in a second tab.
  await page
    .context()
    .route("https://claude.ai/**", (r) => r.fulfill({ body: "Claude sign in", status: 200 }))
  await page.goto(`/login/?next=${encodeURIComponent(next)}`)
  await page.getByLabel("Password", { exact: true }).fill("correct-horse-battery-staple")
  await page.getByRole("button", { name: "Sign in" }).click()
}

const box = async (page: Page) => (await page.request.get(`${MOCK}/__mock/state`)).json()
const keyField = (page: Page) => page.getByLabel("Paste your API key")
const connect = (page: Page) => page.getByRole("button", { name: "Connect", exact: true })

test("one key: detected, checked, tested, and the setup goes on by itself", async ({ page }) => {
  await open(page, "claimed", "/onboarding/")
  await expect(keyField(page)).toBeInViewport()
  await expect(connect(page)).toBeInViewport()
  await expect(page.getByText("Create one (billed by the provider per use)")).toBeVisible()
  await shot(page, "01-key")

  await keyField(page).fill("hello-not-a-key")
  await expect(page.getByText(/does not look like a key/)).toBeVisible()
  await keyField(page).fill("sk-proj-invalid-key")
  await expect(page.getByText(/OpenAI key\. It runs Ace/)).toBeVisible()
  await connect(page).click()
  await expect(page.getByText(/rejected this key/)).toBeVisible()
  await shot(page, "02-rejected")

  await keyField(page).fill("sk-ant-api03-good-key-9f3k")
  await connect(page).click()
  await expect(page.getByText("Checking that Ace answers…")).toBeVisible()
  await shot(page, "03-checking")
  await expect.poll(async () => (await box(page)).onboarding.completed).toContain("ai")
  expect((await box(page)).ai.hermes).toMatchObject({ model: "claude-sonnet-5-6", ready: true })
})

test("a test that fails says why; a reload tests again", async ({ page }) => {
  await open(page, "claimed", "/onboarding/")
  await keyField(page).fill("sk-ant-api03-nocredit-key")
  await connect(page).click()
  await expect(page.getByText(/no credit left/)).toBeVisible()
  await shot(page, "04-no-answer")
  await page.reload()
  await expect(page.getByText("Checking that Ace answers…")).toBeVisible()
  await expect(page.getByText(/no credit left/)).toBeVisible()
  await page.getByRole("button", { name: "Use another key" }).click()
  await page.getByRole("button", { name: "Back" }).click()
  await page.getByRole("button", { name: "Use another key" }).click()
  await keyField(page).fill("sk-or-v1-good-key-1234")
  await connect(page).click()
  await expect.poll(async () => (await box(page)).onboarding.completed).toContain("ai")
  expect((await box(page)).ai.hermes.provider).toBe("openrouter")
})

test("Claude plan: opens in a new tab, survives a reload, recovers from a wrong code", async ({
  page,
}) => {
  await open(page, "claimed", "/onboarding/")
  const popup = page.waitForEvent("popup")
  await page.getByRole("button", { name: "Sign in with Claude" }).click()
  await expect((await popup).getByText("Claude sign in")).toBeVisible()
  const code = page.getByLabel(/Paste the code/)
  await expect(code).toBeVisible()
  await page.reload()
  await expect(code).toBeEnabled()
  await shot(page, "05-code")

  await code.fill("wrong-code")
  await page.getByRole("button", { name: "Finish sign in" }).click()
  await expect(page.getByText(/That code didn't work/)).toBeVisible()
  await shot(page, "06-wrong-code")
  await page.getByRole("button", { name: "Get a new link" }).click()
  await code.fill("good-code-1234")
  await page.getByRole("button", { name: "Finish sign in" }).click()
  await expect(page.getByText("Your coding agents use your Claude plan.")).toBeVisible()
  await expect(keyField(page)).toBeVisible() // Ace still needs a key
})

test("a sign in the box forgot offers a new code; a blocked tab shows the link", async ({
  page,
}) => {
  await open(page, "claimed", "/onboarding/")
  await keyField(page).waitFor()
  await page.evaluate(() => sessionStorage.setItem("agentbox.sign-in.coding", "gone"))
  await page.reload()
  await expect(page.getByText("This code has expired. Get a new one.")).toBeVisible()
  await page.evaluate("window.open = () => null")
  await page.getByRole("button", { name: "Get a new link" }).click()
  await expect(page.getByRole("link", { name: "Open the sign in page" })).toBeVisible()
  await shot(page, "07-blocked")
})

test("Settings: another model is used and tested right away", async ({ page }) => {
  await open(page, "onboarded", "/settings/")
  await expect(page.getByText("Ace's model")).toBeVisible()
  await page.getByLabel("Anthropic", { exact: true }).fill("sk-ant-invalid-key")
  await page.getByRole("button", { name: "Save" }).first().click()
  await expect(page.getByText(/rejected this key/)).toBeVisible()
  await page.getByRole("button", { name: "Model", exact: true }).click()
  await page.getByPlaceholder("Search models").fill("opus")
  await page.getByRole("option", { name: "claude-opus-5-6" }).click()
  await page.getByRole("button", { name: "Use this model" }).click()
  await expect(page.getByText("Checking that Ace answers…")).toBeVisible()
  await expect(page.getByText("Ace answered.")).toBeVisible()
  await expect(page.locator("#ai")).not.toContainText(/hermes/i)
  await page.locator("#ai").screenshot({
    path: join(SHOTS, `${test.info().project.name}-ai-08-settings.png`),
  })
})

test("one Claude sign in for everything, on boxes that allow it", async ({ page }) => {
  await open(page, "claimed", "/onboarding/", { planForAce: "shared" })
  await expect(page.getByText("One sign in for Ace and your coding agents.")).toBeInViewport()
  await expect(keyField(page)).toBeVisible()
  await shot(page, "09-plan-first")
  await page.getByRole("button", { name: "Sign in with Claude" }).click()
  await page.getByLabel(/Paste the code/).fill("good-code-1234")
  await page.getByRole("button", { name: "Finish sign in" }).click()
  await expect.poll(async () => (await box(page)).onboarding.completed).toContain("ai")
  expect((await box(page)).ai.hermes).toMatchObject({ source: "claude-account", ready: true })
})

test("a Claude login that stopped working is renewed first", async ({ page }) => {
  await open(page, "claimed", "/onboarding/", {
    planForAce: "shared",
    probeError: "Your AI provider rejected the login. Connect it again.",
  })
  const signIn = async (name: string) => {
    await page.getByRole("button", { name }).click()
    await page.getByLabel(/Paste the code/).fill("good-code-1234")
    await page.getByRole("button", { name: "Finish sign in" }).click()
  }
  await signIn("Sign in with Claude")
  await expect(page.getByText(/rejected the login/)).toBeVisible()
  await shot(page, "10-sign-in-again")
  await signIn("Sign in with Claude again")
  await expect(page.getByText("Checking that Ace answers…")).toBeVisible()
  await expect.poll(async () => (await box(page)).onboarding.completed).toContain("ai")
})

test("unticking a tool takes it off the box", async ({ page }) => {
  await open(page, "onboarded", "/onboarding/?step=toolkit")
  await page.getByTestId("continue").click()
  await expect
    .poll(async () => (await box(page)).installed.clis, { timeout: 60_000 })
    .toContain("cli.gh")
  await page.goto("/onboarding/?step=toolkit")
  const github = page.locator("#pick-cli\\.gh")
  await expect(github).toBeChecked()
  await github.click()
  await page.getByTestId("continue").click()
  await expect.poll(async () => (await box(page)).installed.clis).not.toContain("cli.gh")
})

test("Settings: an owner without a password sees how they sign in", async ({ page, isMobile }) => {
  await open(page, "onboarded", "/settings/", { cloudOwner: true })
  await expect(page.getByText("You sign in through your Agentbox account.")).toBeVisible()
  await expect(page.getByLabel("Current password")).toHaveCount(0)
  await expect(page.getByRole("link", { name: "Open the template" })).toHaveAttribute(
    "href",
    /\/templates#draft=/,
  )
  await expect(page.getByRole("link", { name: "Billing and invoices" })).toHaveAttribute(
    "href",
    /\/from-box\?box=box_1&to=billing$/,
  )
  // On a phone the navigation is behind its button.
  if (!isMobile) await expect(page.getByRole("link", { name: "Billing and server" })).toBeVisible()
})

test("a self hosted box shows nothing of Agentbox Cloud", async ({ page }) => {
  await open(page, "onboarded", "/settings/")
  await expect(page.getByLabel("Current password")).toBeVisible()
  await expect(page.getByText("Agentbox Cloud")).toHaveCount(0)
  await expect(page.getByRole("link", { name: "Billing and server" })).toHaveCount(0)
})
