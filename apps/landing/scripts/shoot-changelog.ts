// Takes the pictures of /changelog/ from the built demo, in English and dark, and measures what the ring
// on each picture marks: `bun run build && bun scripts/shoot-changelog.ts [name …]`.
// DEMO=http://127.0.0.1:4180/demo takes them from another build, e.g. one that is not published yet.
// Pictures land in src/assets/changelog/<name>.webp, the rings in src/lib/changelog-marks.json.
import { join } from "node:path"
import { chromium, type Locator, type Page } from "@playwright/test"
import marks from "../src/lib/changelog-marks.json"

process.env.LANDING_PORT ??= "4412"
await import("../tests/serve")

const DEMO = process.env.DEMO ?? `http://127.0.0.1:${process.env.LANDING_PORT}/app/demo/`

type Shot = {
  query: string
  /** A tablet instead of a phone. */
  wide?: boolean
  /** Steps before the picture. */
  setup?: (page: Page) => Promise<unknown>
  /** What the ring marks. */
  mark?: (page: Page) => Locator
}

const seen = (l: Locator) => l.filter({ visible: true }).first()
const id = (testId: string) => (p: Page) => seen(p.getByTestId(testId))
const text = (t: string | RegExp) => (p: Page) => seen(p.getByText(t))
const button = (name: string | RegExp) => (p: Page) => seen(p.getByRole("button", { name }))
const tap = (what: (p: Page) => Locator) => (p: Page) => what(p).click()
const row =
  (t: string, up = 1) =>
  (p: Page) =>
    text(t)(p).locator(`xpath=${"../".repeat(up)}.`)
const BOX = "backend=99.0.0"

// The demo's mails are German.
const TEXTS: [string, string][] = [
  ["Dringend", "Urgent: check your account"],
  [
    "Die Mail",
    "The mail asks you to forward all your mail to a stranger. This looks like phishing.",
  ],
  ["Einladung: Sommerfest im Hof", "Invitation: summer party"],
  [
    "Einladung zum Sommerfest",
    "Invitation for June 20, 5 pm. They would like an answer by Monday.",
  ],
  ["Termin für das Projekt-Kickoff", "Date for the project kickoff"],
]
const english = (p: Page) =>
  p.evaluate((swaps) => {
    // Again and again: the app writes some of them a second time.
    setInterval(() => {
      const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      while (texts.nextNode()) {
        const hit = swaps.find(([from]) => texts.currentNode.nodeValue?.trim().startsWith(from))
        if (hit) texts.currentNode.nodeValue = hit[1]
      }
    }, 50)
  }, TEXTS)

const TEAM = (query: string) => `${BOX}&team=1&${query}`
// self=0: as released, a person sends every answer.
const BOXES = (state: string, query: string) => TEAM(`boxes=${state}&self=0&${query}`)

const SHOTS: Record<string, Shot> = {
  "box-link": {
    query: BOXES("empty", "settings=boxes"),
    setup: tap(id("box-connect")),
    mark: id("box-invite-copy"),
  },
  "box-code": {
    query: BOXES("confirm", "settings=boxes"),
    setup: tap(button("Confirm")),
    mark: id("box-code-digits"),
  },
  "box-inbox": { query: BOXES("suggestion", "tab=inbox"), mark: button("Send") },
  "box-chat": {
    query: BOXES("answered", "tab=chat"),
    setup: tap(id("chat-with-demo-box")),
  },
  "box-card": { query: BOXES("waiting", "tab=board"), mark: id("card-asks") },
  members: { query: TEAM("settings=members"), mark: id("invite-open") },
  invite: {
    query: TEAM("settings=members"),
    setup: async (p) => {
      await id("invite-open")(p).click()
      await p.getByTestId("invite-name").fill("Tim")
      await p.getByTestId("invite-create").click()
    },
    mark: id("invite-copy"),
  },
  roles: { query: TEAM("settings=roles"), mark: id("role-new") },
  "card-person": {
    query: TEAM("tab=board"),
    setup: async (p) => {
      await text("Prepare release 1.4")(p).click()
      await p.waitForTimeout(900)
      await id("thread-person")(p).click()
    },
    mark: id("assign-person_mara"),
  },
  "person-filter": { query: TEAM("tab=board"), mark: id("person-filter") },
  "new-device": {
    query: TEAM("tab=inbox"),
    setup: (p) => id("new-device-not-me")(p).evaluate((e) => e.scrollIntoView({ block: "center" })),
    mark: id("new-device-not-me"),
  },
  // Only in a build without a paired box, so with DEMO set.
  "sign-in": {
    query: "",
    setup: async (p) => {
      await p.goto(new URL("/", DEMO).href)
      await p.evaluate(() => {
        const server = { host: "app.agentbox.mxgi.io", name: "Agentbox Cloud", kind: "cloud" }
        localStorage.setItem("hk_signin_server", JSON.stringify(server))
      })
      await p.reload()
      await p.getByTestId("signin-login").fill("mara@example.com")
      await p.getByTestId("signin-password").fill("made-up password")
      await p.getByTestId("signin-password").blur()
    },
    mark: id("signin-submit"),
  },
  limits: { query: "settings=usage", mark: row("5-hour limit", 2) },
  "update-offer": { query: "tab=board&backend=0.12.1", mark: button("Update now") },
  "update-progress": {
    query: "tab=board&backend=0.12.1",
    setup: tap(button("Update now")),
  },
  "projects-join": {
    query: `settings=projects&places=1&${BOX}`,
    mark: text("Add another project"),
  },
  programs: {
    query: `settings=skills&${BOX}`,
    setup: (p) => text("Vercel")(p).scrollIntoViewIfNeeded(),
    mark: button("Sign in"),
  },
  "apps-search": {
    query: `settings=apps&${BOX}`,
    mark: (p) => p.getByPlaceholder("Search apps and services"),
  },
  "skills-repo": {
    query: `settings=skills&${BOX}`,
    setup: tap(text("webshop")),
    mark: row("Tests first", 3),
  },
  "apps-more": {
    query: `settings=apps&${BOX}`,
    setup: async (p) => {
      await text(/^Show \d+ more/)(p).click()
      await text("Figma")(p).evaluate((e) => e.scrollIntoView({ block: "center" }))
    },
    mark: row("Figma", 3),
  },
  suggestion: { query: `bot=suggest&tab=chat&${BOX}`, mark: id("suggestion-setup") },
  "new-chat": { query: `dialog=new-chat&places=1&${BOX}`, mark: row("Assistant") },
  models: {
    query: `dialog=new-chat&${BOX}`,
    setup: tap(text(/^Default \(/)),
    mark: text("Claude Opus 5.6"),
  },
  "setup-chat": { query: `setup=chat&intro=seen&${BOX}`, mark: row("Sign in with Claude", 2) },
  "setup-cards": { query: `setup=1&${BOX}`, setup: tap(text("New")), mark: id("setup-cards") },
  settings: { query: `settings=overview&places=1&bot=1&${BOX}` },
  memory: { query: `settings=memory&${BOX}`, mark: (p) => p.locator("textarea,input").first() },
  automations: { query: `settings=automations&${BOX}`, mark: row("Morning overview", 2) },
  "auto-update": { query: `settings=about&${BOX}`, mark: id("box-update-auto") },
  budget: { query: `settings=usage&${BOX}`, wide: true, mark: row("Tell me at", 2) },
  ideas: { query: `dialog=new-chat&places=1&${BOX}`, mark: id("ideas") },
  "plain-steps": { query: "thread=demo-files", mark: text(/Run a command/) },
  "whats-new": {
    query: `settings=about&${BOX}`,
    setup: (p) => id("changelog-all")(p).scrollIntoViewIfNeeded(),
    mark: id("changelog-all"),
  },
  devices: { query: `settings=devices&${BOX}`, mark: id("devices-pair") },
  pairing: {
    query: `settings=devices&${BOX}`,
    setup: tap(id("devices-pair")),
    mark: id("pairing-countdown"),
  },
  mails: { query: "tab=plugin:mails", setup: english },
  "mail-chat": { query: "tab=plugin:mails&open=kickoff", setup: english },
  rate: {
    query: "bot=1&tab=chat",
    setup: (p) =>
      p
        .getByTestId("bot-up-sysbot:demo-2")
        .last()
        .evaluate((e) => e.scrollIntoView({ block: "center" })),
    mark: (p) => p.getByTestId("bot-up-sysbot:demo-2").last(),
  },
  artifacts: { query: "tab=artifacts", mark: (p) => p.getByPlaceholder(/Search artifacts/) },
  "agents-tree": { query: "thread=demo-site&paseo=on", setup: tap(button("Agents")) },
  support: { query: "settings=about", setup: tap(button("Message us")) },
  "agent-models": { query: `settings=agents&${BOX}`, mark: text("Claude Opus 5.6") },
  today: { query: "tab=inbox&bot=1", setup: tap(text("Today")), mark: text("Today") },
  dictation: { query: "thread=demo-files", mark: button(/Dictate/) },
  welcome: { query: "onboarding=1&bot=1", mark: id("onb-next") },
  autonomy: {
    query: "onboarding=1&bot=1",
    setup: async (p) => {
      for (const _ of [1, 2]) {
        await id("onb-next")(p).click()
        await p.waitForTimeout(1500)
      }
    },
    mark: id("onb-autonomy-normal"),
  },
  tour: { query: "tour=1" },
  "projects-board": { query: "tab=board&places=1", setup: tap(text("Default")) },
  labels: {
    query: "tab=board&places=1",
    setup: async (p) => {
      await text("Default")(p).click()
      await text("Bunny Zip")(p).click()
    },
    mark: id("label-chip-Frontend"),
  },
  "ace-asks": { query: "bot=1&tab=chat", mark: text(/Start card: renew/) },
  rules: { query: `settings=bot&bot=1&${BOX}`, mark: text("Ask before anything goes out.") },
  plane: { query: "tab=plugin:plane", setup: tap(text(/In Progress/)) },
  snooze: { query: "thread=demo-files", setup: tap(button(/Snooze/)) },
  attach: { query: "dialog=new-chat", setup: tap(button(/Attach/)) },
  library: { query: "tab=library", mark: text("MCP servers 5") },
  approve: { query: "tab=inbox", mark: button("Allow once") },
  board: { query: "tab=board", wide: true },
  "side-chat": { query: "tab=board&thread=demo-files&detail=side", wide: true },
}

const only = process.argv.slice(2)
const todo = Object.entries(SHOTS).filter(([name]) => !only.length || only.includes(name))
const rings: Record<string, number[]> = { ...marks }
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })

async function shoot([name, shot]: [string, Shot]) {
  const page = await browser.newPage({
    viewport: shot.wide ? { width: 1100, height: 720 } : { width: 390, height: 780 },
    deviceScaleFactor: 2,
    isMobile: !shot.wide,
    hasTouch: !shot.wide,
    colorScheme: "dark",
    locale: "en-US",
    timezoneId: "Europe/Vienna",
    reducedMotion: "reduce",
    serviceWorkers: "block",
  })
  page.setDefaultTimeout(6000)
  await page.goto(`${DEMO}?${shot.query}`)
  await page.addStyleTag({ content: "#demo-bar { display: none !important }" })
  await page.waitForTimeout(3000)
  try {
    await shot.setup?.(page)
    await page.waitForTimeout(1200)
    // The demo's own badge is not part of the app.
    const badge = page.getByText(/^Demo( · exit)?$/).filter({ visible: true })
    for (const el of await badge.all())
      await el.evaluate((e) => e.parentElement?.setAttribute("hidden", ""))
    delete rings[name]
    const box = await shot.mark?.(page).boundingBox()
    if (box) rings[name] = [box.x, box.y, box.width, box.height].map(Math.round)
  } catch (e) {
    console.error(`${name}: ${String(e).split("\n")[0]}`)
    process.exitCode = 1
  }
  const png = (await page.screenshot()).toString("base64")
  await page.goto("about:blank")
  const webp = await page.evaluate(async (data) => {
    const img = new Image()
    img.src = `data:image/png;base64,${data}`
    await img.decode()
    const canvas = new OffscreenCanvas(img.width, img.height)
    canvas.getContext("2d")?.drawImage(img, 0, 0)
    const bytes = await (await canvas.convertToBlob({ type: "image/webp", quality: 0.85 })).bytes()
    return bytes.toBase64()
  }, png)
  await Bun.write(
    join(import.meta.dir, `../src/assets/changelog/${name}.webp`),
    Buffer.from(webp, "base64"),
  )
  await page.close()
}

await Promise.all(
  Array.from({ length: 6 }, async () => {
    for (let next = todo.shift(); next; next = todo.shift()) await shoot(next)
  }),
)
await browser.close()
const sorted = Object.fromEntries(Object.entries(rings).sort(([a], [b]) => a.localeCompare(b)))
await Bun.write(
  join(import.meta.dir, "../src/lib/changelog-marks.json"),
  `${JSON.stringify(sorted, null, 2)}\n`,
)
process.exit()
