import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { expect, type Page, test } from "@playwright/test"

const MOCK = `http://127.0.0.1:${process.env.MOCK_PORT ?? 7799}`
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

test("claim, connect AI, introduction, a few questions, your Agentbox", async ({ page }) => {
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
  await expect(page.getByRole("button", { name: "Claim and meet Ace" })).toBeDisabled()
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD)
  await expect(page.getByText(/^Strong|^Very strong/)).toBeVisible()
  await shot(page, "01-setup")
  await page.getByRole("button", { name: "Claim and meet Ace" }).click()

  // ---- 1. Connect AI: one key, then the setup goes on by itself (details: connect-ai.spec.ts)
  await expect(page).toHaveURL(/\/onboarding\//)
  await expect(heading(page, /Welcome to your box/)).toBeVisible()
  await page.getByLabel("Paste your API key").fill(API_KEY)
  await page.getByRole("button", { name: "Connect", exact: true }).click()

  // ---- the introduction of Agentbox comes first and leads back to Ace
  await expect(page).toHaveURL(/\/hermes\/onboarding\?setup=1$/)
  await page.getByRole("link", { name: "Get started" }).click()

  // ---- 2. Ace asks what fits the work; everything else happens in the background
  await expect(page.getByTestId("guide-reply").first()).toContainText("Hi Ada, I'm Ace!")
  await page.getByRole("button", { name: "I build web apps" }).click()
  const question = page.getByTestId("guide-question")
  await expect(question).toContainText("What do you build with?")
  await question.getByRole("button", { name: "React and Next.js" }).click()
  await question.getByRole("button", { name: "Python" }).click()
  await shot(page, "03-chat-question")
  await question.getByTestId("send-answers").click()
  await expect(page.getByText("React and Next.js, Python")).toBeVisible()

  // Code: sign in once, the box adds its key, the picked repository becomes a project.
  const code = page.getByTestId("guide-panel-repos")
  await expect(code.getByRole("button", { name: "Bitbucket" })).toBeVisible()
  await expect(page.getByTestId("next-card")).toHaveCount(0)
  await code.getByRole("button", { name: "Sign in to GitHub" }).click()
  await expect(code.getByText("Your box added its SSH key there.")).toBeVisible()
  await code.getByLabel("ada-example/agentbox-ui").check()
  await shot(page, "03-chat-code")
  await code.getByRole("button", { name: "Bring 1 project" }).click()

  const rules = page.getByTestId("guide-panel-soul")
  await rules.getByRole("button", { name: "Keep answers short" }).click()
  await shot(page, "03-chat-rules")
  await rules.getByTestId("continue").click()
  const card = page.getByTestId("next-card")
  await expect(card).toContainText("Your box is ready to use")
  await expect(card).toContainText("developer tools")
  await shot(page, "03-chat")

  // ---- 3. Your Agentbox: what is set up and what else there is
  await card.getByTestId("to-last-step").click()
  await expect(page).toHaveURL(/step=apply/)
  const list = page.getByTestId("setup-list")
  await expect(list.getByRole("listitem")).toHaveCount(8)
  await expect(list.getByRole("link", { name: /Code and projects/ })).toContainText(
    "ada-example/agentbox-ui",
  )
  const soul: { markdown: string } = await rpc(page, "soul/get", {})
  expect(soul.markdown).toContain("- Keep answers short and get to the point.")

  // Another part of the setup is one tap away and comes back here with the answers kept.
  const idea = page.getByRole("button", { name: /^Look through agentbox-ui/ })
  const field = page.getByLabel("First task")
  await idea.click()
  await expect(field).toHaveValue(/agentbox-ui/)
  await list.getByRole("link", { name: /Extra assistants/ }).click()
  await page.getByRole("button", { name: "Back to your Agentbox setup" }).click()
  await expect(field).toHaveValue(/agentbox-ui/)
  await shot(page, "04-your-agentbox")
  await idea.click()
  await expect(field).toHaveValue("")
  await idea.click()
  await expect(next(page)).toHaveText("Open with this task")
  await next(page).click()
  await expect(page).toHaveURL(/\/hermes\/\?compose=Look/)
})

test("finance: Ace asks for mail and services instead of code", async ({ page }) => {
  await reset(page, "connected", { runLineDelayMs: 5 })
  await signIn(page)
  await page.getByRole("button", { name: "I lead finance" }).click()
  await page.getByRole("button", { name: "Invoices" }).click()
  await page.getByTestId("send-answers").click()
  const services = page.getByTestId("guide-panel-accounts")
  await expect(services.getByText("Google with Gmail and Calendar")).toBeVisible()
  await expect(services.getByText("Stripe", { exact: true }).first()).toBeVisible()
  await expect(services.getByText(/GitHub/)).toHaveCount(0)
  await shot(page, "03-chat-services")
  await services.getByRole("button", { name: /^Open Google/ }).click()
  await services.getByRole("checkbox", { name: /Google/ }).check()
  await services.getByTestId("continue").click()

  // The rest can wait: the last screen is always in reach.
  await page.getByRole("button", { name: "Finish now, set up the rest later" }).click()
  await expect(
    page.getByTestId("setup-list").getByRole("link", { name: /Browser logins/ }),
  ).toContainText("Change")
  await expect(page.getByLabel("First task")).toHaveValue("")
  await next(page).click()
  await expect(page).toHaveURL(/\/hermes\/$/)
})

test("Bitbucket: the box's key is added by hand, repositories by address", async ({ page }) => {
  await reset(page, "onboarded", { runLineDelayMs: 5 })
  await signIn(page, "/onboarding/?step=repos&from=agentbox")
  await expect(heading(page, "Code and projects")).toBeVisible()
  await page.getByRole("button", { name: "Bitbucket" }).click()
  await page.getByRole("button", { name: "Create the key" }).click()
  await expect(page.getByRole("link", { name: "Copy key and open Bitbucket" })).toBeVisible()
  await page.getByRole("button", { name: "Check connection" }).click()
  await page
    .getByLabel("Repository address")
    .fill("git clone git@bitbucket.org:ada-example/shop.git")
  await page.getByRole("button", { name: "Add", exact: true }).click()
  await expect(page.getByRole("button", { name: "ada-example/shop" })).toBeVisible()
  await shot(page, "07-bitbucket")
  await next(page).click()
  await expect(page).toHaveURL(/\/hermes\/$/)
  await expect
    .poll(async () =>
      (await rpc(page, "repos/local", {})).map((r: { fullName: string }) => r.fullName),
    )
    .toEqual(["ada-example/shop"])
})

test("last step: Skip opens Agentbox right away", async ({ page }) => {
  await reset(page, "connected", { runLineDelayMs: 5 })
  await signIn(page)
  await page.getByRole("button", { name: "I build web apps" }).click()
  await page.getByRole("button", { name: "Finish now, set up the rest later" }).click()
  await page.getByTestId("skip-to-hermes").click()
  await expect(page).toHaveURL(/\/hermes\/$/)
})

test("every setup form works on its own and returns to where it was opened", async ({ page }) => {
  await reset(page, "connected", { runLineDelayMs: 5 })
  await signIn(page)
  await expect(page.getByTestId("guide-reply").first()).toContainText("Hi Ada")
  const form = (step: string) => page.goto(`/onboarding/?step=${step}`)

  // ---- About you: the way through the setup without the chat
  await page.getByTestId("use-form").click()
  await expect(heading(page, "About you")).toBeVisible()
  // Role cards are real toggle buttons: keyboard works.
  const manager = page.getByRole("button", { name: /Manager/ })
  await manager.focus()
  await page.keyboard.press("Space")
  await expect(manager).toHaveAttribute("aria-pressed", "true")
  await page.keyboard.press("Enter")
  await expect(manager).toHaveAttribute("aria-pressed", "false")
  await page.getByRole("button", { name: /Developer/ }).click()
  await page.getByLabel(/Describe your work/).fill("I build web apps and review PRs.")
  await shot(page, "03-role")
  await next(page).click()
  await expect(page).toHaveURL(/step=apply/)
  await page.getByRole("button", { name: "Back", exact: true }).click()
  await expect(page.getByTestId("next-card")).toBeVisible()

  // ---- Tools: suggestion + library search
  await page.getByTestId("next-card").getByRole("button", { name: "Change" }).click()
  await expect(heading(page, "Your toolkit")).toBeVisible()
  await page.getByRole("button", { name: "Show them" }).click()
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
  await expect(page.getByTestId("next-card")).toBeVisible()

  // ---- How Ace works
  await form("soul")
  await expect(heading(page, "How Ace works")).toBeVisible()
  const soul = page.getByLabel("Your instructions")
  const generated = page.getByText("Kept up to date by agentbox")
  await expect(generated).toBeHidden()
  await page.getByText("Technical details Ace uses").click()
  await expect(generated).toBeVisible()
  await soul.click()
  await soul.press("End")
  await soul.pressSequentially("\n- Prefer TypeScript.")
  await shot(page, "05-soul")
  await next(page).click()

  // ---- Apps and services: OAuth connector and API key
  await expect(page.getByTestId("next-card")).toBeVisible()
  await form("accounts")
  await expect(heading(page, "Apps and services")).toBeVisible()
  const sentry = page.getByRole("region", { name: "Sentry" })
  await sentry.getByRole("button", { name: /Connect/ }).click()
  await expect(sentry.getByText("Finish signing in in the box browser below.")).toBeVisible()
  // On a phone the streamed browser is replaced by a hint.
  if (test.info().project.name === "desktop") await expect(sentry.locator("iframe")).toBeVisible()
  await expect(sentry.getByText(/^Connected/)).toBeVisible()
  const postgres = page.getByRole("region", { name: /Postgres/ })
  await postgres.getByLabel("DATABASE_URI").fill("postgres://readonly:secret@db.internal/app")
  await postgres.getByRole("button", { name: /Save/ }).click()
  await expect(postgres.getByText("Saved and installed")).toBeVisible()
  expect(await page.content()).not.toContain("readonly:secret")
  await shot(page, "06-accounts")
  await next(page).click()

  // ---- Code and projects: gh device flow, git identity, SSH key
  await expect(page.getByTestId("next-card")).toBeVisible()
  await form("repos")
  await expect(heading(page, "Code and projects")).toBeVisible()
  const github = page.getByRole("region", { name: "GitHub", exact: true })
  await github.getByRole("button", { name: "Sign in to GitHub" }).click()
  await expect(github.getByText("7C2F-9B41")).toBeVisible()
  await shot(page, "07-repos-device-code")
  await expect(page.getByText("Signed in to GitHub as @ada-example.")).toBeVisible()
  await expect(page.getByRole("button", { name: "Saved", exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Advanced: SSH key" }).click()
  await expect(page.getByText(/^ssh-ed25519 /)).toBeVisible()
  await page.getByLabel("ada-example/agentbox-ui").check()
  await shot(page, "07-repos")
  await next(page).click()

  // ---- Extra assistants: the main button creates what is left
  await expect(page.getByTestId("next-card")).toBeVisible()
  await form("agents")
  await expect(heading(page, "Extra assistants")).toBeVisible()
  await expect(page.getByRole("article", { name: "Reviewer" })).toBeVisible()
  await shot(page, "08-agents")
  await page
    .getByRole("article", { name: "Inbox assistant" })
    .getByRole("button", { name: "Discard" })
    .click()
  await expect(next(page)).toHaveText("Create 1")
  await next(page).click()
  await expect(page.getByTestId("next-card")).toBeVisible()
  const profiles: { slug: string }[] = await rpc(page, "profiles/list", {})
  expect(profiles.map((p) => p.slug)).toEqual(["default", "reviewer"])

  // ---- Browser logins: control ends when the page is left
  await form("browser")
  await expect(heading(page, "Browser logins")).toBeVisible()
  if (test.info().project.name === "mobile") {
    await expect(page.getByText("Signing in works best on a computer.")).toBeVisible()
    await expect(page.locator("iframe")).toHaveCount(0)
  } else {
    await page.getByLabel("Take control").click()
    await expect(page.getByText("You have control.")).toBeVisible()
    await shot(page, "09-browser")
  }
  await next(page).click()
  await expect(page.getByTestId("next-card")).toBeVisible()
  await expect
    .poll(async () => (await rpc(page, "browser/status", {})).locked, { timeout: 5000 })
    .toBe(false)
  const state = await (await page.request.get(`${MOCK}/__mock/state`)).json()
  expect(state.onboarding.completed).toEqual(
    expect.arrayContaining(["ai", "role", "soul", "accounts", "repos", "agents", "browser"]),
  )
})

test("skip → open Agentbox works from the first step", async ({ page }) => {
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
  await confirm.getByRole("button", { name: "Open Agentbox" }).click()
  await expect(page).toHaveURL(/\/hermes\/onboarding$/) // the introduction was not seen yet
  // Onboarding is finished now, so the console opens instead of the wizard.
  await page.goto("/")
  await expect(page.getByRole("heading", { name: /your box is ready/ })).toBeVisible()
})

/** A phone gets a link instead of a QR code, which it cannot scan from its own screen. */
const pairingEntry = (page: Page) =>
  page.locator("svg[data-slot=qr-code]").or(page.getByRole("link", { name: "Open on this phone" }))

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

test("hand-off: install starts by itself, survives a reload, never blocks Agentbox", async ({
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
  const status = page.getByTestId("install-status")
  await expect(status).toContainText(/Installing your tools, \d+ of \d+/)

  // A reload reattaches to the same run instead of starting another one.
  await page.reload()
  await expect(status).toContainText(/Installing your tools, \d+ of \d+/)
  await status.getByRole("button", { name: "Details" }).click()
  const list = page.getByRole("list", { name: "Your tools" })
  await expect(list.getByRole("listitem")).toHaveCount(15)
  await expect(list).toContainText("Installing")
  await expect(list).toContainText("Up next")
  await expect(list).not.toContainText("Loading")
  await shot(page, "11-install-details")
  const runs: { kind: string }[] = await rpc(page, "runs/list", { limit: 100 })
  expect(runs.filter((r) => r.kind === "apply")).toHaveLength(1)

  // Agentbox opens while the tools are still installing.
  await next(page).click()
  await expect(page).toHaveURL(/\/hermes\//)
})

test("chat: failures can be retried, keys are refused, forms open inline", async ({ page }) => {
  await reset(page, "connected")
  await signIn(page)
  const input = page.getByTestId("guide-input")
  const say = async (text: string) => {
    await input.fill(text)
    await page.keyboard.press("Enter")
  }
  await say("fail")
  await expect(page.getByText("Your AI plan has reached its limit.")).toBeVisible()
  await page.getByRole("button", { name: "Try again" }).click()
  await expect(page.getByText("Here I am again.")).toBeVisible()
  await say("restart")
  await expect(page.getByText("Ace is restarting with your new tools…")).toBeVisible()
  await expect(page.getByText("I'm back.")).toBeVisible()

  // A key never becomes a message; it stays in the field so it can be removed.
  await say(API_KEY)
  await expect(page.getByText("That looks like a key.")).toBeVisible()
  await expect(page.getByRole("list", { name: "Setup chat" })).not.toContainText(API_KEY)

  // A failed poll keeps the chat on the screen.
  await page.route("**/api/rpc/guide/get**", (r) => r.abort())
  await say("I build web apps")
  await page.waitForTimeout(9000)
  await expect(page.getByText("I'm back.")).toBeVisible()
  await page.unroute("**/api/rpc/guide/get**")
  await page.reload()
  await page.getByRole("button", { name: "Python" }).click()
  await page.getByTestId("send-answers").click()
  for (const step of ["repos", "soul"])
    await page.getByTestId(`guide-panel-${step}`).getByRole("button", { name: "Not now" }).click()
  await expect(page.getByTestId("next-card")).toBeVisible()

  // Forms open in the chat, start at their top and survive a reload.
  await say("Sign in to GitHub")
  const accounts = page.getByTestId("guide-panel-accounts")
  const title = accounts.getByRole("heading", { name: "Apps and services" })
  await expect(title).toBeInViewport()
  await expect(page.getByText("Not sure? Choose Deny and ask Ace what it does.")).toBeVisible()
  await page.getByRole("button", { name: "Allow once" }).click()
  await expect(page.getByText("Answered: Allow once")).toBeVisible()
  await page.reload()
  await expect(title).toBeVisible()
  await accounts.getByTestId("continue").click()
  await expect(page.getByText("Done: Apps and services")).toBeVisible()
  await expect(accounts).toHaveCount(0)

  // The stage stays dark: the theme hotkey is off here.
  await page.getByText("Done: Apps and services").click()
  await page.keyboard.press("d")
  await expect(page.locator("html")).toHaveClass(/dark/)
})

test.describe("locale", () => {
  test.use({ locale: "de-DE", timezoneId: "America/Sao_Paulo" })

  test("timezone and language default to the browser's and stay editable", async ({ page }) => {
    await reset(page, "claimed")
    await signIn(page, "/onboarding/?step=role")
    await expect(heading(page, "About you")).toBeVisible()
    await expect(page.getByRole("combobox", { name: "Timezone" })).toHaveText(/America\/Sao Paulo/)
    const language = page.getByRole("combobox", { name: "Language" })
    await expect(language).toHaveText("German")
    await language.click()
    await page.getByRole("option", { name: "French" }).click()
    await page.getByRole("button", { name: /Developer/ }).click()
    await next(page).click()
    await expect(page).toHaveURL(/step=apply/)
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
  await expect(pairingEntry(page)).toBeVisible()
  await expect(dialog.getByText(/expires in \d+:\d\d/)).toBeVisible()
  await shot(page, "11-devices-pair")
  await dialog.getByRole("tab", { name: "Command line" }).click()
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
  await expect(page.getByText("Ace", { exact: true }).first()).toBeVisible()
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
    // Customers know the assistant as Ace only.
    await expect(page.locator("body")).not.toContainText(/hermes/i)
    await shot(page, name)
  }
  await expect(page.getByText("Disk 81% full")).toBeVisible()
  await page.goto("/runs/")
  await expect(page.getByRole("link", { name: "Install 4 tools" })).toBeVisible()
  if (test.info().project.name === "mobile") {
    await page.goto("/desktop/")
    await expect(page.getByRole("link", { name: "Open anyway" })).toHaveAttribute(
      "href",
      "/browser/",
    )
  }
  await page.goto("/reset/")
  await expect(page.getByRole("heading", { name: "Reset the owner password" })).toBeVisible()
  await shot(page, "26-reset")
  await page.goto("/login/")
  await shot(page, "27-login")
})

test("console: a download comes back after a question", async ({ page }) => {
  await reset(page, "onboarded")
  await signIn(page, "/settings/")
  const choose = (name: string, content: string) =>
    page
      .getByLabel("Download to bring back")
      .setInputFiles({ name, mimeType: "application/gzip", buffer: Buffer.from(content) })
  const confirm = page.getByRole("button", { name: "Replace and bring back" })

  await choose("photo.tar.gz", "photo")
  await expect(page.getByRole("alertdialog")).toContainText("Bring back photo.tar.gz?")
  await confirm.click()
  await expect(page.getByText("This file is not a complete download")).toBeVisible()

  await choose("agentbox-2026-12-25.tar.gz", "download")
  await confirm.click()
  await expect(page.getByText("Your work is back")).toBeVisible()
  await expect(page.getByText("This file is not a complete download")).toHaveCount(0)
  await shot(page, "28-restored")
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
  // After the sign in navigation, focus starts at Ace's heading.
  await expect(heading(page, /Welcome to your box/)).toBeFocused()
  const key = page.getByLabel("Paste your API key")
  await key.fill(API_KEY)
  await page.route("**/api/rpc/**", (r) =>
    r.request().method() === "POST" ? r.abort() : r.continue(),
  )
  await page.getByRole("button", { name: "Connect", exact: true }).click()
  await expect(page.getByText("The box cannot be reached. Check your connection")).toBeVisible()
  await expect(page.getByText("Failed to fetch")).toHaveCount(0)
  // The key is still in the field: retrying does not mean pasting it again.
  await expect(key).toHaveValue(API_KEY)
  await expect(key).toHaveAccessibleDescription(/cannot be reached/)
  await page.unroute("**/api/rpc/**")
  await page.getByRole("button", { name: "Connect", exact: true }).click()
  await page.getByRole("link", { name: "Get started" }).click()
  await expect(page.getByTestId("guide-reply").first()).toBeVisible()
})
