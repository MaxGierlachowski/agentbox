// Records the hosted signup flow as a short video: sign in by mail link, start the trial, create a
// box, wait until it is ready, open it. The panel and control plane are real (the `dev` role:
// PGlite, fake Stripe, fake Hetzner servers that report back like a box); the mail inbox and the
// box page behind the edge are stand-ins, and the video says so in a badge.
//
//   bun run --cwd apps/cloud-web build
//   bun e2e/video/hosted/record.ts           # → e2e/video/out/hosted/agentbox-hosted.mp4
import { existsSync } from "node:fs"
import { mkdir, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { chromium, expect, type Locator } from "@playwright/test"
import { $ } from "bun"
import { logo, style } from "../cards"
import { cursorScript } from "../cursor"

const HERE = import.meta.dir
const OUT = process.env.OUT ?? join(HERE, "../out/hosted")
const PORT = 8796
const APP = `http://localhost:${PORT}`
const EMAIL = "ada@example.org"
const SIZE = { width: 1440, height: 900 }
const executablePath =
  process.env.CHROME_PATH ??
  (existsSync(chromium.executablePath()) ? undefined : "/opt/pw-browsers/chromium")

await rm(OUT, { recursive: true, force: true })
await mkdir(join(OUT, "work"), { recursive: true })

// ---- control plane, dev role ---------------------------------------------------------------------
const api = Bun.spawn(["bun", "src/main.ts", "dev"], {
  cwd: join(HERE, "../../../apps/cloud"),
  env: { ...process.env, PORT: String(PORT), APP_URL: APP, PGLITE_DIR: "", LOG_LEVEL: "warn" },
  stdout: "pipe",
})
process.on("exit", () => api.kill())
let stdout = ""
;(async () => {
  for await (const chunk of api.stdout) stdout += new TextDecoder().decode(chunk)
})()
for (
  let i = 0;
  !(await fetch(`${APP}/healthz`).then(
    (r) => r.ok,
    () => false,
  ));
  i++
) {
  if (i > 150) throw new Error("the control plane did not come up")
  await Bun.sleep(200)
}

/** The sign-in mail the dev role prints instead of sending. */
async function mail() {
  for (let i = 0; i < 50; i++) {
    const m = stdout.match(/--- mail to (\S+): (.+)\n([\s\S]*?)\n---/)
    if (m) return { to: m[1], subject: m[2], text: m[3] ?? "" }
    await Bun.sleep(200)
  }
  throw new Error("no sign-in mail on stdout")
}

// ---- recording -----------------------------------------------------------------------------------
const browser = await chromium.launch({ slowMo: 40, executablePath })
const context = await browser.newContext({
  viewport: SIZE,
  deviceScaleFactor: 1,
  locale: "en-US",
  timezoneId: "Europe/Berlin",
  recordVideo: { dir: join(OUT, "work"), size: SIZE },
})
await context.addInitScript(cursorScript, false)
const page = await context.newPage()
const t0 = Date.now()
const marks: Record<string, number> = {}
const mark = (id: string) => {
  marks[id] = (Date.now() - t0) / 1000
  console.log(`▶ ${id}`)
}
const pause = (ms: number) => page.waitForTimeout(ms)
const click = async (target: Locator, hold = 350) => {
  await target.scrollIntoViewIfNeeded()
  const box = await target.boundingBox()
  if (box) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 20 })
  await pause(hold)
  await target.click()
}
const type = async (target: Locator, text: string) => {
  await click(target, 150)
  await target.pressSequentially(text, { delay: 55 })
}
const heading = (name: string) => page.getByRole("heading", { name })

mark("signup")
await page.goto(APP)
await expect(heading("Sign in to agentbox Hosted")).toBeVisible()
await pause(1800)
await type(page.getByLabel("Email"), EMAIL)
await click(page.getByRole("button", { name: "Email me a sign-in link" }))
await expect(heading("Check your email")).toBeVisible()
await pause(2200)

mark("inbox")
const m = await mail()
const link = m.text.match(/https?:\/\/\S+/)?.[0] ?? ""
const body = m.text
  .replace(link, "")
  .replace(/\n{2,}/g, "\n")
  .trim()
await page.route("https://mail.example/", (route) =>
  route.fulfill({
    contentType: "text/html",
    body: inbox(m.to ?? EMAIL, m.subject ?? "", body, link),
  }),
)
await page.goto("https://mail.example/")
await pause(2500)
await click(page.getByRole("link", { name: "Sign in" }), 600)

mark("confirm")
await expect(heading("Sign in to agentbox Hosted")).toBeVisible()
await pause(1500)
await click(page.getByRole("button", { name: "Continue" }))
await expect(heading("Your boxes")).toBeVisible()
await pause(2500)

mark("trial")
await click(page.getByTestId("trial-callout").getByRole("button", { name: "Start 7-day trial" }))
await expect(page.getByText("You are subscribed.")).toBeVisible()
await pause(2500)

mark("box")
await click(page.getByRole("button", { name: "New box" }))
const dialog = page.getByRole("dialog", { name: "New box" })
await type(dialog.getByLabel("Name"), "Research")
await pause(400)
await click(dialog.getByText("Helsinki"), 200)
await pause(900)
await click(dialog.getByRole("button", { name: "Create box" }))
const card = page.getByTestId("box-card").filter({ hasText: "Research" })
await expect(card.getByRole("list", { name: "Progress" })).toBeVisible()
await pause(2500)

await expect(card.locator("[data-status]", { hasText: "Ready" })).toBeVisible({ timeout: 180_000 })
mark("ready")
await pause(3000)

mark("open")
await page.route(/^https:\/\/[a-z0-9-]+\.box\.localhost\//, (route) =>
  route.fulfill({ contentType: "text/html", body: boxPage(new URL(route.request().url()).host) }),
)
await click(card.getByRole("button", { name: "Open box" }), 600)
await expect(heading("Research")).toBeVisible()
await pause(3500)
mark("end")

const video = page.video()
await context.close()
await browser.close()
api.kill()
if (video) await rename(await video.path(), join(OUT, "work/raw.webm"))

// ---- stand-ins -----------------------------------------------------------------------------------
function htmlPage(content: string) {
  return `<!doctype html><html><head><style>
    body { margin: 0; font: 16px -apple-system, "Segoe UI", Arial, sans-serif; background: #f4f4f5; color: #18181b; }
    .bar { height: 56px; background: #fff; border-bottom: 1px solid #e4e4e7; display: flex; align-items: center; padding: 0 28px; font-weight: 600; }
    .wrap { max-width: 760px; margin: 48px auto; background: #fff; border: 1px solid #e4e4e7; border-radius: 14px; padding: 36px 44px; }
    .meta { color: #71717a; font-size: 14px; margin-bottom: 6px; }
    h1 { font-size: 24px; margin: 6px 0 22px; }
    p { line-height: 1.6; white-space: pre-line; }
    a.btn { display: inline-block; margin: 18px 0 8px; padding: 12px 22px; border-radius: 10px; background: #18181b; color: #fff; text-decoration: none; font-weight: 600; }
  </style></head><body>${content}</body></html>`
}
function inbox(to: string, subject: string, text: string, href: string) {
  return htmlPage(`<div class="bar">Inbox</div><div class="wrap">
    <div class="meta">From: agentbox Hosted</div><div class="meta">To: ${to}</div>
    <h1>${subject}</h1><p>${text}</p><a class="btn" href="${href}">Sign in</a></div>`)
}
function boxPage(host: string) {
  return htmlPage(`<div class="bar">${host}</div><div class="wrap">
    <h1 role="heading">Research</h1>
    <p>Your box is running. Its own setup starts here: connect your AI account, then Hermes guides you through the rest.</p></div>`)
}

// ---- cut ----------------------------------------------------------------------------------------
const work = join(OUT, "work")
const ENC = [
  "-c:v",
  "libx264",
  "-preset",
  "medium",
  "-crf",
  "20",
  "-pix_fmt",
  "yuv420p",
  "-r",
  "30",
]
const ff = (args: string[]) => $`ffmpeg -v error -y ${args}`
const png = (name: string) => join(work, `${name}.png`)

const CHAPTERS: Record<string, [string, string]> = {
  signup: [
    "Anmelden",
    "Mail Adresse eingeben, Link aus der Mail öffnen, fertig. Ein Passwort gibt es nicht.",
  ],
  trial: [
    "Testphase starten",
    "7 Tage kostenlos. Im echten Ablauf geht es dafür kurz über Stripe Checkout.",
  ],
  box: [
    "Box anlegen",
    "Name und Standort wählen. Der Server wird eingerichtet und meldet sich, sobald er bereit ist.",
  ],
  open: [
    "Box öffnen",
    "Ein Klick, und die Box öffnet sich über die Edge. Ab hier geht es in der Box weiter.",
  ],
}
const BADGES = {
  panel: "Echtes Cloud Panel · Testmodus",
  mail: "Postfach nachgestellt",
  box: "Box Seite nachgestellt",
}

// Bottom left, where the panel has nothing.
const BADGE = `.badge { top: auto; right: auto; bottom: 22px; left: 22px; padding: 8px 16px; font-size: 19px; }`
const cards = await chromium.launch({ executablePath })
const canvas = await cards.newPage({ viewport: SIZE })
const shot = async (name: string, html: string, transparent = false) => {
  await canvas.setContent(
    `<html><head><style>${style}${BADGE}</style></head><body${transparent ? ' style="background:transparent"' : ""}>${html}</body></html>`,
  )
  await canvas.screenshot({ path: png(name), omitBackground: transparent })
}
await shot(
  "intro",
  `<div class="card">${logo}<h1>agentbox Hosted</h1><p>Vom ersten Besuch bis zur laufenden Box: anmelden, Testphase starten, Box anlegen und öffnen.</p><div class="small" style="font-family:inherit">Echtes Cloud Panel im Testmodus. Stripe und die Server sind simuliert.</div></div>`,
)
for (const [i, [id, [title, text]]] of Object.entries(CHAPTERS).entries())
  await shot(
    `chapter-${id}`,
    `<div class="card">${logo}<div class="n">Schritt ${i + 1} von 4</div><h1>${title}</h1><p>${text}</p></div>`,
  )
await shot(
  "outro",
  `<div class="card">${logo}<h1>Deine Box läuft.</h1><p>Weiter geht es mit der Einrichtung in der Box selbst.</p></div>`,
)
for (const [name, text] of Object.entries(BADGES))
  await shot(`badge-${name}`, `<div class="badge">${text}</div>`, true)
await cards.close()

let n = 0
const clip = () => join(work, `${String(n++).padStart(2, "0")}.mp4`)
async function still(name: string, seconds: number) {
  const out = clip()
  const fade = `fade=in:0:9,fade=out:st=${(seconds - 0.4).toFixed(2)}:d=0.4`
  await ff([
    "-loop",
    "1",
    "-t",
    String(seconds),
    "-i",
    png(name),
    "-vf",
    `fps=30,${fade}`,
    ...ENC,
    out,
  ])
  return out
}
async function piece(from: string, to: string, badge: keyof typeof BADGES) {
  const out = clip()
  await ff([
    ...["-ss", (marks[from] ?? 0).toFixed(3), "-to", (marks[to] ?? 0).toFixed(3)],
    ...["-i", join(work, "raw.webm"), "-i", png(`badge-${badge}`)],
    "-filter_complex",
    `[0:v]setpts=PTS-STARTPTS,fps=30[v];[v][1:v]overlay=0:0`,
    ...ENC,
    out,
  ])
  return out
}

const parts = [
  await still("intro", 4.5),
  await still("chapter-signup", 3.5),
  await piece("signup", "inbox", "panel"),
  await piece("inbox", "confirm", "mail"),
  await piece("confirm", "trial", "panel"),
  await still("chapter-trial", 3.5),
  await piece("trial", "box", "panel"),
  await still("chapter-box", 3.5),
  await piece("box", "ready", "panel"),
  await piece("ready", "open", "panel"),
  await still("chapter-open", 3.5),
  await piece("open", "end", "box"),
  await still("outro", 3.5),
]
const list = join(work, "list.txt")
await writeFile(list, parts.map((p) => `file '${p}'`).join("\n"))
const final = join(OUT, "agentbox-hosted.mp4")
await ff(["-f", "concat", "-safe", "0", "-i", list, "-c", "copy", "-movflags", "+faststart", final])
console.log(`→ ${final}`)
process.exit(0)
