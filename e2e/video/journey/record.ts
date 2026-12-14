// Records the journey video: account on the website → new box → Connect AI → setup with Hermes →
// phone → Mac. The website and cloud panel are a concept (concept.html); the box UI is the real
// static export against the mock server; Agentbox UI runs in its own demo mode.
//
//   AGENTBOX_UI=<agentbox-ui checkout, `npm run build` done> bun e2e/video/journey/record.ts
//
// Output in $OUT (default e2e/video/out/journey): desktop.webm, phone.webm, mac.webm and
// scenes.json (chapter starts in seconds per recording).
import { existsSync } from "node:fs"
import { mkdir, rename, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { chromium, expect, type Locator, type Page } from "@playwright/test"
import { cursorScript } from "../cursor"

const HERE = import.meta.dir
const ROOT = join(HERE, "../../..")
const OUT = process.env.OUT ?? join(HERE, "../out/journey")
// HERMES_UI: the variable's name before Hermes UI became Agentbox UI.
const AGENTBOX_UI = process.env.AGENTBOX_UI ?? process.env.HERMES_UI
if (!AGENTBOX_UI)
  throw new Error("Set AGENTBOX_UI to an agentbox-ui checkout with app/dist-web built")
const WEB = "http://localhost:3199"
const MOCK = "http://127.0.0.1:7799"
const CONCEPT = "http://127.0.0.1:4300"
const HUI = "http://127.0.0.1:4180"
const DESKTOP = { width: 1440, height: 900 }
const PHONE = { width: 390, height: 844 }

// ---- servers ------------------------------------------------------------------------------------
const procs = [
  Bun.spawn(["bun", "mock-server/index.ts"], { cwd: join(ROOT, "e2e"), stdout: "ignore" }),
  Bun.spawn(["bun", "static-server.ts"], { cwd: join(ROOT, "e2e"), stdout: "ignore" }),
  Bun.spawn(["node", "app/e2e/serve.mjs", "4180"], { cwd: AGENTBOX_UI, stdout: "ignore" }),
]
process.on("exit", () => {
  for (const p of procs) p.kill()
})
const fonts = join(
  dirname(Bun.resolveSync("geist/package.json", join(ROOT, "apps/web"))),
  "dist/fonts",
)
const concept = Bun.serve({
  hostname: "127.0.0.1",
  port: 4300,
  fetch(req) {
    const path = new URL(req.url).pathname
    if (path === "/fonts/geist.woff2")
      return new Response(Bun.file(`${fonts}/geist-sans/Geist-Variable.woff2`))
    if (path === "/fonts/geist-mono.woff2")
      return new Response(Bun.file(`${fonts}/geist-mono/GeistMono-Variable.woff2`))
    return new Response(
      Bun.file(join(HERE, path === "/terminal" ? "terminal.html" : "concept.html")),
    )
  },
})
const up = async (url: string) => {
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(url)
        .then((r) => r.status < 500)
        .catch(() => false)
    )
      return
    await Bun.sleep(200)
  }
  throw new Error(`${url} did not come up`)
}
await Promise.all([up(`${MOCK}/api/setup/status`), up(`${WEB}/login/`), up(`${HUI}/`)])
await fetch(`${MOCK}/__mock/reset`, {
  method: "POST",
  body: JSON.stringify({ preset: "claimed", runLineDelayMs: 70 }),
})

// ---- recording helpers --------------------------------------------------------------------------
await rm(join(OUT, "raw"), { recursive: true, force: true })
await mkdir(join(OUT, "raw"), { recursive: true })
// The bundled browser of this Playwright, else the preinstalled one (like e2e/playwright.config.ts).
const executablePath =
  process.env.CHROME_PATH ??
  (existsSync(chromium.executablePath()) ? undefined : "/opt/pw-browsers/chromium")
const browser = await chromium.launch({ slowMo: 50, executablePath })
const scenes: Record<string, { id: string; start: number }[]> = {}

async function recording(name: string, size: { width: number; height: number }, phone = false) {
  const context = await browser.newContext({
    viewport: size,
    deviceScaleFactor: 1,
    locale: "en-US",
    timezoneId: "Europe/Berlin",
    ...(phone ? { isMobile: true, hasTouch: true } : {}),
    recordVideo: { dir: join(OUT, "raw"), size },
  })
  await context.addInitScript(cursorScript, phone)
  const page = await context.newPage()
  const t0 = Date.now()
  scenes[name] = []
  const r = {
    page,
    context,
    chapter: (id: string) => {
      scenes[name]?.push({ id, start: (Date.now() - t0) / 1000 })
      console.log(`▶ ${name}: ${id}`)
    },
    pause: (ms: number) => page.waitForTimeout(ms),
    /** Glides the cursor to the element, then clicks it. */
    click: async (target: Locator, hold = 300) => {
      await target.scrollIntoViewIfNeeded()
      const box = await target.boundingBox()
      if (box) {
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 20 })
        await page.waitForTimeout(hold)
      }
      await target.click()
    },
    type: async (target: Locator, text: string, delay = 40) => {
      await r.click(target, 150)
      await target.pressSequentially(text, { delay })
    },
    done: async () => {
      const video = page.video()
      await context.close()
      if (video) await rename(await video.path(), join(OUT, `${name}.webm`))
    },
  }
  return r
}

const slowScroll = async (page: Page, dy: number) => {
  for (let i = 0; i < 10; i++) {
    await page.mouse.wheel(0, dy / 10)
    await page.waitForTimeout(60)
  }
}

// ---- 1. Desktop: website, new box, Connect AI, setup with Hermes, pairing ------------------------
{
  const r = await recording("desktop", DESKTOP)
  const { page } = r
  // The cloud panel hands the owner over to their box signed in (ADR 0016); here: a mock login.
  await r.context.request.post(`${WEB}/api/auth/login`, {
    data: { password: "correct-horse-battery-staple" },
  })
  // Hand-off to Agentbox UI lands in its demo mode.
  await r.context.route(`${WEB}/hermes/**`, (route) =>
    route.fulfill({ status: 302, headers: { location: `${HUI}/demo` } }),
  )

  r.chapter("account")
  await page.goto(`${CONCEPT}/?box=${encodeURIComponent(`${WEB}/onboarding/`)}&step=1700`)
  await r.pause(2500)
  await r.click(page.getByTestId("start-trial"), 600)
  await r.pause(800)
  const signup = page.locator("#signup")
  await r.type(signup.getByLabel("Name"), "Ada Example")
  await r.type(signup.getByLabel("Email"), "ada@example.org")
  await r.type(signup.getByLabel("Password"), "Tidal-Orbit-Fennel-42", 30)
  await r.click(page.getByRole("button", { name: "Create account" }))
  await r.pause(2200)
  await r.click(page.getByRole("link", { name: "Start 7-day trial" }), 500)

  r.chapter("box")
  await r.pause(1500)
  await r.click(page.getByRole("button", { name: "Create your first box" }))
  await r.pause(500)
  await r.type(page.locator("#create").getByLabel("Name"), "Ada's box", 60)
  await r.click(page.getByText("Helsinki"), 200)
  await r.click(page.getByText("Falkenstein"), 200)
  await r.click(page.getByRole("button", { name: "Create box" }))
  const open = page.getByRole("link", { name: "Open box" })
  await expect(open).toBeVisible({ timeout: 20_000 })
  await r.pause(1500)
  await r.click(open, 600)

  r.chapter("ai")
  await expect(page.getByRole("heading", { name: "Connect your AI" })).toBeVisible()
  await r.pause(2000)
  await r.click(page.getByRole("button", { name: "Add account" }))
  await r.click(page.getByRole("button", { name: "Start sign-in" }))
  await expect(page.getByRole("link", { name: /Open claude\.ai/ })).toBeVisible()
  await r.pause(1500)
  await r.type(page.getByLabel(/Paste the code/), "abcd-efgh-1234", 50)
  await r.click(page.getByRole("button", { name: "Finish sign-in" }))
  await expect(page.getByText(/Signed in as/)).toBeVisible()
  await r.pause(1200)
  await r.click(page.getByRole("button", { name: "Done" }))
  await r.click(page.getByRole("radio", { name: /Claude subscription/ }))
  await r.click(page.getByRole("button", { name: "Sign in for Hermes" }))
  await r.type(page.getByLabel(/Paste the code/), "hermes-code-5678", 45)
  await r.click(page.getByRole("button", { name: "Finish sign-in" }))
  await r.click(page.getByRole("button", { name: "Done" }))
  await expect(page.getByText(/Now: .*via Claude subscription/)).toBeVisible()
  await r.pause(1500)
  await r.click(page.getByTestId("continue"), 600)

  r.chapter("guide")
  const reply = page.getByTestId("guide-reply").first()
  await expect(reply).toContainText("Hi Ada!", { timeout: 15_000 })
  await r.pause(2500)
  await r.type(
    page.getByTestId("guide-input"),
    "I run a small SaaS. I build the web app and review pull requests.",
    32,
  )
  await r.pause(400)
  await page.keyboard.press("Enter")
  const toolkit = page.getByTestId("guide-panel-toolkit")
  await expect(toolkit.getByRole("heading", { name: "Your toolkit" })).toBeVisible()
  await r.pause(1500)
  await slowScroll(page, 500)
  await r.pause(1800)
  await r.click(toolkit.getByTestId("continue"), 500)
  const accounts = page.getByTestId("guide-panel-accounts")
  await expect(accounts.getByRole("heading", { name: "Connect accounts" })).toBeVisible()
  await r.pause(1800)
  const signIn = accounts.getByRole("button", { name: /Sign in to GitHub/ }).first()
  if (await signIn.isVisible()) {
    await r.click(signIn)
    await expect(accounts.getByText(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/).first()).toBeVisible()
    await r.pause(3000)
  }
  await r.click(accounts.getByTestId("continue"), 500)
  const apply = page.getByTestId("guide-panel-apply")
  await expect(apply.getByTestId("run-log")).toBeVisible({ timeout: 15_000 })
  await r.pause(1200)
  await expect(apply.getByTestId("run-log")).toHaveAttribute("data-status", "succeeded", {
    timeout: 60_000,
  })
  await r.pause(2500)
  await r.click(apply.getByTestId("continue"), 600)
  await expect(page).toHaveURL(/4180/, { timeout: 15_000 })
  await r.pause(3500)

  r.chapter("pair")
  await page.goto(`${WEB}/devices/?pair=1`)
  const dialog = page.getByRole("dialog", { name: "Pair a device" })
  await expect(dialog.locator("svg[data-slot=qr-code]")).toBeVisible()
  await r.pause(4000)
  r.chapter("end")
  await r.done()
}

const pairing = (await (await fetch(`${MOCK}/__mock/state`)).json()).pairing as {
  endpointId: string
  code: string
} | null

// ---- 2. Phone: Agentbox UI, a new chat, an approval -------------------------------------------------
{
  const r = await recording("phone", PHONE, true)
  const { page } = r
  r.chapter("phone")
  await page.goto(`${HUI}/demo`)
  await r.pause(3000)
  await r.click(page.getByText("New chat").last(), 500)
  await r.pause(600)
  await r.type(
    page.locator("textarea").first(),
    "Check the open pull requests and tell me what needs my review.",
    38,
  )
  await r.pause(500)
  await page.locator("textarea").first().press("Enter")
  await r.pause(6000)
  await page.goBack()
  await r.pause(1500)
  const inbox = page.getByText("Inbox").last()
  if (await inbox.isVisible()) {
    await r.click(inbox, 400)
    await r.pause(1800)
    const allow = page.getByRole("button", { name: "Allow once" }).first()
    if (await allow.isVisible()) {
      await r.click(allow, 800)
      await r.pause(2500)
    }
  }
  r.chapter("end")
  await r.done()
}

// ---- 3. Mac: agentbox connect, then Agentbox UI on localhost -----------------------------------------
{
  const r = await recording("mac", DESKTOP)
  const { page } = r
  r.chapter("mac")
  const q = new URLSearchParams({
    endpoint: pairing?.endpointId ?? "",
    code: pairing?.code ?? "",
  })
  await page.goto(`${CONCEPT}/terminal?${q}`)
  await expect(page.locator("body[data-done]")).toBeAttached({ timeout: 30_000 })
  await r.pause(800)
  r.chapter("mac-ui")
  await page.goto(`${HUI}/demo`)
  await r.pause(2500)
  await r.click(page.getByText("New chat").last(), 500)
  await r.pause(700)
  await r.type(
    page.locator("textarea").first(),
    "Plan the release for Friday: open pull requests, changelog and a draft announcement.",
    32,
  )
  await r.pause(500)
  await page.locator("textarea").first().press("Enter")
  await r.pause(7000)
  r.chapter("end")
  await r.done()
}

await browser.close()
concept.stop()
for (const p of procs) p.kill()
await writeFile(join(OUT, "scenes.json"), `${JSON.stringify(scenes, null, 2)}\n`)
console.log(`recordings → ${OUT}`)
