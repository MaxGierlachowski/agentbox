import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { expect, type Page, test } from "@playwright/test"

const MOCK = "http://127.0.0.1:7799"
const OTP = "river-lamp-oak-mint-fold-acre"
const PASSWORD = "Tidal-Orbit-Fennel-42"
const API_KEY = "sk-ant-api03-test-key-abcdefghij-9f3k"
const SHOTS = join(import.meta.dirname, "screenshots")
mkdirSync(SHOTS, { recursive: true })

async function shot(page: Page, name: string) {
  const project = test.info().project.name
  // Let toasts and transitions settle so screenshots are comparable.
  await page.evaluate("window.scrollTo(0, 0)")
  await page.waitForTimeout(250)
  await page.screenshot({ path: join(SHOTS, `${project}-${name}.png`), fullPage: true })
}

async function reset(
  page: Page,
  preset: "fresh" | "claimed" | "connected" | "onboarded",
  options: { runLineDelayMs?: number } = {},
) {
  const res = await page.request.post(`${MOCK}/__mock/reset`, { data: { preset, ...options } })
  expect(res.ok()).toBe(true)
}

const heading = (page: Page, name: string | RegExp) => page.getByRole("heading", { level: 1, name })
const next = (page: Page) => page.getByTestId("continue")

test("claim, every onboarding step, hand-off to Agentbox UI", async ({ page }) => {
  await reset(page, "fresh")

  // ---- gate: an unclaimed box sends everyone to /setup/
  await page.goto("/")
  await expect(page).toHaveURL(/\/setup\/$/)

  // ---- claim with the OTP from the URL fragment
  await page.goto(`/setup/#otp=${OTP}`)
  await expect(page.getByLabel("One-time code")).toHaveValue("river lamp oak mint fold acre")
  await expect(page).toHaveURL(/\/setup\/$/) // fragment removed from the address bar
  await page.getByLabel("Your name").fill("Ada Example")
  await page.getByLabel("Email").fill("ada@example.org")
  await page.getByLabel("Password", { exact: true }).fill("short")
  await expect(page.getByText("Use 12 or more characters.")).toBeVisible()
  await expect(page.getByRole("button", { name: "Claim and meet Hermes" })).toBeDisabled()
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD)
  await expect(page.getByText(/^Strong|^Very strong/)).toBeVisible()
  await shot(page, "01-setup")
  await page.getByRole("button", { name: "Claim and meet Hermes" }).click()

  // ---- 1. Connect AI: Hermes asks for a model on the stage
  await expect(page).toHaveURL(/\/onboarding\//)
  await expect(heading(page, /Welcome to your box/)).toBeVisible()
  await expect(page.getByLabel("Message to Hermes")).toBeDisabled()
  // An API key is write-only: it never comes back to the page.
  await page.getByRole("radio", { name: /Anthropic API key/ }).click()
  await page.getByLabel("Anthropic API key").fill(API_KEY)
  await page.getByRole("button", { name: "Save" }).click()
  await expect(page.getByText(/Anthropic key saved/)).toBeVisible()
  expect(await page.content()).not.toContain(API_KEY)
  // Hermes signs in with its own Claude OAuth.
  await page.getByRole("radio", { name: /Claude subscription/ }).click()
  await page.getByRole("button", { name: "Sign in with Claude" }).click()
  await expect(page.getByRole("link", { name: /Open claude\.ai/ })).toBeVisible()
  await page.getByLabel(/Paste the code/).fill("hermes-code-5678")
  await page.getByRole("button", { name: "Finish sign-in" }).click()
  await expect(page.getByText("Signed in as ada@example.org")).toBeVisible()
  await page.getByRole("button", { name: "Done" }).click()
  await expect(page.getByText(/Now: .*via Claude subscription/)).toBeVisible()
  await page.getByRole("button", { name: "Test Hermes" }).click()
  await expect(page.getByText(/Hermes answered/)).toBeVisible()
  await shot(page, "02-ai")

  // ---- All AI settings: Claude accounts for the coding agents, on the full form
  await page.getByRole("button", { name: "Open all AI settings" }).click()
  await expect(heading(page, "Connect your AI")).toBeVisible()
  await page.getByRole("button", { name: "Add account" }).click()
  await page.getByRole("button", { name: "Start sign-in" }).click()
  await expect(page.getByRole("link", { name: /Open claude\.ai/ })).toBeVisible()
  await page.getByLabel(/Paste the code/).fill("abcd-efgh-1234")
  await page.getByRole("button", { name: "Finish sign-in" }).click()
  await expect(page.getByText("Signed in as personal@example.org")).toBeVisible()
  await page.getByRole("button", { name: "Done" }).click()
  await expect(page.getByText("••••9f3k")).toBeVisible()
  await shot(page, "02-ai-settings")
  await next(page).click()

  // ---- With a working AI, Hermes takes over in a chat; the forms stay one click away.
  await expect(page.getByTestId("guide-reply").first()).toContainText("Hi Ada!")
  await page.getByTestId("switch-mode").click()

  // ---- 2. Who are you? (and resume after reload)
  await expect(heading(page, "Who are you?")).toBeVisible()
  await page.goto("/onboarding/")
  await expect(heading(page, "Who are you?")).toBeVisible()
  // Role cards are real toggle buttons: keyboard works.
  const manager = page.getByRole("button", { name: /Manager/ })
  await manager.focus()
  await page.keyboard.press("Space")
  await expect(manager).toHaveAttribute("aria-pressed", "true")
  await page.keyboard.press("Enter")
  await expect(manager).toHaveAttribute("aria-pressed", "false")
  await page.getByRole("button", { name: /Developer/ }).click()
  await expect(page.getByRole("button", { name: /Developer/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await page.getByLabel(/Describe your work/).fill("I build web apps and review PRs.")
  await shot(page, "03-role")
  await next(page).click()

  // ---- 3. Toolkit: suggestion + library search
  await expect(heading(page, "Your toolkit")).toBeVisible()
  await expect(page.getByRole("checkbox", { name: "GitHub CLI" })).toBeChecked()
  await page
    .getByRole("checkbox", { name: /Postgres/ })
    .first()
    .check()
  await page.getByRole("combobox", { name: "Search the library" }).fill("sentry")
  const result = page.getByRole("option", { name: /Sentry/ }).first()
  await expect(result).toBeVisible()
  await shot(page, "04-toolkit-search")
  await result.click()
  await expect(result.getByText("Added")).toBeVisible()
  await page.getByRole("combobox", { name: "Search the library" }).fill("")
  await shot(page, "04-toolkit")
  await next(page).click()

  // ---- 4. SOUL
  await expect(heading(page, "Your SOUL")).toBeVisible()
  await expect(page.getByText("Generated by agentbox")).toBeVisible()
  const soul = page.getByLabel("Your SOUL.md sections")
  await soul.click()
  await soul.press("End")
  await soul.pressSequentially("\n- Prefer TypeScript.")
  await shot(page, "05-soul")
  await next(page).click()

  // ---- 5. Connect accounts: gh device flow, OAuth MCP, API-key card, git identity
  await expect(heading(page, "Connect accounts")).toBeVisible()
  const github = page.getByRole("region", { name: "GitHub", exact: true })
  await github.getByRole("button", { name: "Sign in to GitHub" }).click()
  await expect(github.getByText("7C2F-9B41")).toBeVisible()
  await shot(page, "06-accounts-device-code")
  await expect(github.getByText("Signed in as @ada-example")).toBeVisible()
  const sentry = page.getByRole("region", { name: "Sentry" })
  await sentry.getByRole("button", { name: /Connect/ }).click()
  await expect(sentry.getByText("Finish signing in in the box browser below.")).toBeVisible()
  await expect(sentry.locator("iframe")).toBeVisible()
  await expect(sentry.getByText(/^Connected/)).toBeVisible()
  const postgres = page.getByRole("region", { name: /Postgres/ })
  await postgres.getByLabel("DATABASE_URI").fill("postgres://readonly:secret@db.internal/app")
  await postgres.getByRole("button", { name: /Save/ }).click()
  await expect(postgres.getByText("Saved and installed")).toBeVisible()
  expect(await page.content()).not.toContain("readonly:secret")
  await page.getByRole("button", { name: "Save", exact: true }).click()
  await expect(page.getByRole("button", { name: "Saved", exact: true })).toBeVisible()
  await shot(page, "06-accounts")
  await next(page).click()

  // ---- 6. SSH & repos: key, register, clone into the run drawer
  await expect(heading(page, "SSH & repos")).toBeVisible()
  await page.getByRole("button", { name: "Generate ed25519 key" }).click()
  await expect(page.getByText(/^ssh-ed25519 /)).toBeVisible()
  await page.getByRole("button", { name: "Add to GitHub" }).click()
  await expect(page.getByText("Added to GitHub", { exact: true })).toBeVisible()
  await page.getByLabel("ada-example/agentbox-ui").check()
  await page.getByRole("button", { name: "Clone 1 repo" }).click()
  const drawer = page.getByRole("dialog")
  await expect(drawer.getByText("Cloning repositories")).toBeVisible()
  await expect(drawer.getByText("Succeeded", { exact: true })).toBeVisible()
  await expect(drawer.locator(".xterm-rows")).toContainText("git clone")
  await shot(page, "07-repos-drawer")
  await page.keyboard.press("Escape")
  await expect(page.getByText("Cloned", { exact: true })).toBeVisible()
  await shot(page, "07-repos")
  await next(page).click()

  // ---- 7. Your agents
  await expect(heading(page, "Your agents")).toBeVisible()
  await expect(page.getByRole("article", { name: "Reviewer" })).toBeVisible()
  await shot(page, "08-agents")
  await page.getByRole("button", { name: "Create all" }).click()
  await expect(page.getByText("Created").first()).toBeVisible()
  await expect(page.getByRole("button", { name: "Create agent" })).toHaveCount(0)
  await next(page).click()

  // ---- 8. Browser logins (skipped after a look)
  await expect(heading(page, "Browser logins")).toBeVisible()
  await expect(
    page.frameLocator('iframe[title="The box\'s browser"]').getByText("Sign in to GitHub"),
  ).toBeVisible()
  await page.getByLabel("Take control").click()
  await expect(page.getByText("You have control.")).toBeVisible()
  await expect(page.getByText("github.com", { exact: true })).toBeVisible()
  await shot(page, "09-browser")
  await page.getByRole("button", { name: "Skip this step" }).click()

  // ---- 9. Hand-off: the install starts by itself
  await expect(heading(page, /Your box is/)).toBeVisible()
  await expect(page.getByTestId("run-log")).toHaveAttribute("data-status", "succeeded", {
    timeout: 30_000,
  })
  await expect(heading(page, "Your box is ready.")).toBeVisible()
  await page.getByRole("button", { name: /Show pairing code/ }).click()
  await expect(page.locator("svg[data-slot=qr-code]")).toBeVisible()
  await shot(page, "10-apply")
  const state = await (await page.request.get(`${MOCK}/__mock/state`)).json()
  expect(state.onboarding.skipped).toContain("browser")
  expect(state.onboarding.completed).toEqual(
    expect.arrayContaining(["ai", "role", "toolkit", "soul", "accounts", "repos", "agents"]),
  )
  await next(page).click()
  await expect(page).toHaveURL(/\/hermes\/\?compose=/)
  await expect(page.getByTestId("compose")).not.toHaveText("(empty)")
})

test("skip → open Agentbox UI works from the first step", async ({ page }) => {
  await reset(page, "claimed")
  await page.goto("/login/?next=/onboarding/")
  await page.getByLabel("Password", { exact: true }).fill("correct-horse-battery-staple")
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(heading(page, /Welcome to your box/)).toBeVisible()
  await page.getByTestId("skip-to-hermes").click()
  // Skipping asks first; "Keep setting up" stays in the wizard.
  const confirm = page.getByRole("alertdialog", { name: "Skip the rest of setup?" })
  await expect(confirm).toBeVisible()
  await confirm.getByRole("button", { name: "Keep setting up" }).click()
  await expect(heading(page, /Welcome to your box/)).toBeVisible()
  await page.getByTestId("skip-to-hermes").click()
  await confirm.getByRole("button", { name: "Open Agentbox UI" }).click()
  await expect(page).toHaveURL(/\/hermes\//)
  // Onboarding is finished now, so the console opens instead of the wizard.
  await page.goto("/")
  await expect(page.getByRole("heading", { name: /your box is ready/ })).toBeVisible()
})

async function signIn(page: Page, next = "/onboarding/") {
  await page.goto(`/login/?next=${encodeURIComponent(next)}`)
  await page.getByLabel("Password", { exact: true }).fill("correct-horse-battery-staple")
  await page.getByRole("button", { name: "Sign in" }).click()
}

const rpc = async (page: Page, path: string, input: unknown) => {
  const res = await page.request.post(`/api/rpc/${path}`, { data: { json: input } })
  expect(res.ok()).toBe(true)
  return (await res.json()).json
}

test("hand-off: install starts by itself, survives a reload, leaving early asks first", async ({
  page,
}) => {
  // A slow install, so there is time to act while it runs.
  await reset(page, "claimed", { runLineDelayMs: 400 })
  await signIn(page)
  await expect(heading(page, /Welcome to your box/)).toBeVisible()
  const skills = [
    "skill.github",
    "skill.systematic-debugging",
    "skill.test-driven-development",
    "skill.requesting-code-review",
    "skill.simplify-code",
    "skill.spike",
    "skill.codebase-inspection",
    "skill.claude-code",
    "skill.frontend-design",
    "skill.webapp-testing",
    "skill.ast-grep",
  ]
  await rpc(page, "onboarding/save", {
    selection: { skills, mcps: ["mcp.github", "mcp.context7"], clis: ["cli.jq", "cli.ripgrep"] },
  })
  await page.goto("/onboarding/?step=apply")
  const log = page.getByTestId("run-log")
  await expect(log).toBeVisible()
  await expect(page.getByTestId("install")).toHaveCount(0)

  // Handing off while items are still installing needs a confirmation.
  await next(page).click()
  const confirm = page.getByRole("alertdialog", { name: "Open Agentbox UI now?" })
  await expect(confirm).toContainText("still running")
  await shot(page, "10-apply-confirm")
  await confirm.getByRole("button", { name: "Stay here" }).click()
  await expect(page).toHaveURL(/step=apply/)

  // A reload reattaches to the same run instead of starting another one.
  await page.reload()
  await expect(log).toHaveAttribute("data-status", "succeeded", { timeout: 30_000 })
  await expect(log.locator(".xterm-rows")).toContainText("run succeeded")
  const runs: { kind: string }[] = await rpc(page, "runs/list", { limit: 100 })
  expect(runs.filter((r) => r.kind === "apply")).toHaveLength(1)

  // Everything installed: no question asked.
  await next(page).click()
  await expect(page).toHaveURL(/\/hermes\//)
})

test("guided setup: Hermes chats and opens each step screen inside the chat", async ({ page }) => {
  await reset(page, "connected")
  await signIn(page)
  await expect(page.getByTestId("guide-reply").first()).toContainText("Hi Ada!")
  await expect(page.getByRole("button", { name: "I build web apps" })).toBeVisible()
  await shot(page, "11-guide-hello")
  await page.getByTestId("guide-input").fill("I build web apps and review PRs.")
  await page.keyboard.press("Enter")
  await expect(
    page.getByRole("list", { name: "Setup chat" }).getByText("I build web apps and review PRs."),
  ).toBeVisible()

  // Hermes picked a toolkit and opens the toolkit screen in the chat.
  const toolkit = page.getByTestId("guide-panel-toolkit")
  await expect(toolkit.getByRole("heading", { name: "Your toolkit" })).toBeVisible()
  await expect(toolkit.getByRole("checkbox", { checked: true }).first()).toBeVisible()
  await shot(page, "11-guide-toolkit")
  // Installing from the proposal starts the toolkit run right away.
  await expect(toolkit.getByTestId("continue")).toHaveText(/Install \d+ items/)
  await toolkit.getByTestId("continue").click()
  await expect(page.getByText("Done: Your toolkit")).toBeVisible()
  await expect(toolkit).toHaveCount(0)

  // Risky commands wait for Allow or Deny.
  await page.getByRole("button", { name: "Allow once" }).click()
  await expect(page.getByText("Answered: Allow once")).toBeVisible()

  // The chat survives a reload.
  const accounts = page.getByTestId("guide-panel-accounts")
  await expect(accounts.getByRole("heading", { name: "Connect accounts" })).toBeVisible()
  await page.reload()
  await expect(accounts.getByRole("heading", { name: "Connect accounts" })).toBeVisible()
  await accounts.getByTestId("continue").click()

  // Last screen: install, then hand-off to Agentbox UI.
  const apply = page.getByTestId("guide-panel-apply")
  await expect(apply.getByTestId("run-log")).toHaveAttribute("data-status", "succeeded", {
    timeout: 30_000,
  })
  await shot(page, "12-guide-apply")
  const runs: { kind: string }[] = await rpc(page, "runs/list", { limit: 100 })
  expect(runs.filter((r) => r.kind === "apply")).toHaveLength(1)
  const state = await (await page.request.get(`${MOCK}/__mock/state`)).json()
  expect(state.onboarding.completed).toEqual(
    expect.arrayContaining(["ai", "role", "toolkit", "accounts"]),
  )
  await apply.getByTestId("continue").click()
  await expect(page).toHaveURL(/\/hermes\//)
})

test.describe("locale", () => {
  test.use({ locale: "de-DE", timezoneId: "America/Sao_Paulo" })

  test("timezone and language default to the browser's and stay editable", async ({ page }) => {
    await reset(page, "claimed")
    await signIn(page, "/onboarding/?step=role")
    await expect(heading(page, "Who are you?")).toBeVisible()
    await expect(page.getByRole("combobox", { name: "Timezone" })).toHaveText(/America\/Sao Paulo/)
    const language = page.getByRole("combobox", { name: "Language" })
    await expect(language).toHaveText("German")
    await language.click()
    await page.getByRole("option", { name: "French" }).click()
    await page.getByRole("button", { name: /Developer/ }).click()
    await next(page).click()
    await expect(heading(page, "Your toolkit")).toBeVisible()
    const state = await (await page.request.get(`${MOCK}/__mock/state`)).json()
    expect(state.onboarding).toMatchObject({ language: "French", timezone: "America/Sao_Paulo" })
  })
})

test("devices: ?pair=1 opens the pairing dialog, a phone pairs, then gets revoked", async ({
  page,
}) => {
  await reset(page, "onboarded")
  await page.goto("/devices/?pair=1")
  await expect(page).toHaveURL(/\/login\/\?next=/)
  await page.getByLabel("Password", { exact: true }).fill("correct-horse-battery-staple")
  await page.getByRole("button", { name: "Sign in" }).click()
  const dialog = page.getByRole("dialog", { name: "Pair a device" })
  await expect(dialog).toBeVisible()
  await expect(dialog.locator("svg[data-slot=qr-code]")).toBeVisible()
  await expect(dialog.getByText(/expires in \d+:\d\d/)).toBeVisible()
  await shot(page, "11-devices-pair")
  await dialog.getByRole("tab", { name: "Laptop" }).click()
  await expect(dialog.getByText(/agentbox connect [0-9a-f]+ --code/)).toBeVisible()
  const res = await page.request.post(`${MOCK}/__mock/pair`, { data: { name: "Ada's phone" } })
  expect(res.ok()).toBe(true)
  await expect(dialog.getByText("Ada's phone is paired")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page).toHaveURL(/\/devices\/$/)
  await expect(page.getByText("Ada's phone")).toBeVisible()
  await shot(page, "12-devices")
  await page.getByRole("button", { name: "Revoke" }).last().click()
  await page.getByRole("alertdialog").getByRole("button", { name: "Revoke" }).click()
  await expect(page.getByText("Ada's phone")).toHaveCount(0)
})

test("console pages render", async ({ page }) => {
  await reset(page, "onboarded")
  await page.goto("/login/")
  await page.getByLabel("Password", { exact: true }).fill("correct-horse-battery-staple")
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page.getByRole("heading", { name: /your box is ready/ })).toBeVisible()
  await expect(page.getByText("Hermes agent")).toBeVisible()
  await shot(page, "20-overview")
  for (const [path, title, name] of [
    ["/toolkit/", "Toolkit", "21-toolkit"],
    ["/agents/", "Agents", "22-agents"],
    ["/desktop/", "Browser", "23-desktop"],
    ["/runs/", "Runs", "24-runs"],
    ["/settings/", "Settings", "25-settings"],
  ] as const) {
    await page.goto(path)
    await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible()
    await shot(page, name)
  }
  await expect(page.getByText("Disk 81% full")).toBeVisible()
  await page.goto("/reset/")
  await expect(page.getByRole("heading", { name: "Reset the owner password" })).toBeVisible()
  await shot(page, "26-reset")
  await page.goto("/login/")
  await shot(page, "27-login")
})

test("console: a query that fails shows an error with Retry", async ({ page }) => {
  await reset(page, "onboarded")
  await signIn(page, "/devices/")
  await expect(page.getByRole("heading", { level: 1, name: "Devices" })).toBeVisible()
  await page.route("**/api/rpc/devices/list", (route) =>
    route.fulfill({ status: 503, body: "box restarting" }),
  )
  await page.reload()
  const error = page.getByTestId("error-state")
  await expect(error).toContainText("Could not load your devices", { timeout: 30_000 })
  await shot(page, "13-devices-error")
  await page.unroute("**/api/rpc/devices/list")
  await error.getByRole("button", { name: "Retry" }).click()
  await expect(error).toHaveCount(0)
  await expect(page.getByText("Ada's laptop")).toBeVisible()
})

test("connect AI: an API key survives a failed save, the error is readable, focus starts at the heading", async ({
  page,
}) => {
  await reset(page, "claimed")
  await signIn(page)
  // After the sign in navigation, focus starts at Hermes' heading.
  await expect(heading(page, /Welcome to your box/)).toBeFocused()
  await page.getByRole("radio", { name: /Anthropic API key/ }).click()
  const key = page.getByLabel("Anthropic API key")
  await key.fill(API_KEY)
  await page.route("**/api/rpc/**", (r) =>
    r.request().method() === "POST" ? r.abort() : r.continue(),
  )
  await page.getByRole("button", { name: "Save" }).click()
  await expect(page.getByText("The box cannot be reached. Check your connection")).toBeVisible()
  await expect(page.getByText("Failed to fetch")).toHaveCount(0)
  // The key is still in the field: retrying does not mean pasting it again.
  await expect(key).toHaveValue(API_KEY)
  await expect(key).toHaveAccessibleDescription(/cannot be reached/)
  await page.unroute("**/api/rpc/**")
  await page.getByRole("button", { name: "Save" }).click()
  await expect(page.getByText(/Anthropic key saved/)).toBeVisible()
})
