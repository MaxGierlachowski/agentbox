// Stitches the journey video from the recordings of record.ts (desktop, phone, mac + scenes.json):
//   agentbox-journey.mp4   1440x900 H.264 with German chapter cards and "Konzept"/"Testdaten" badges
//
//   bun e2e/video/journey/stitch.ts
import { mkdir, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { chromium } from "@playwright/test"
import { $ } from "bun"
import { logo, style } from "../cards"

const OUT = process.env.OUT ?? join(import.meta.dir, "../out/journey")
const W = 1440
const H = 900
const FPS = 30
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
  String(FPS),
]
const work = join(OUT, "work")
await rm(work, { recursive: true, force: true })
await mkdir(work, { recursive: true })

type Scenes = Record<string, { id: string; start: number }[]>
const scenes = (await Bun.file(join(OUT, "scenes.json")).json()) as Scenes
const span = (rec: string, id: string) => {
  const list = scenes[rec] ?? []
  const i = list.findIndex((c) => c.id === id)
  return { from: list[i]?.start ?? 0, to: list[i + 1]?.start ?? 0 }
}

// ---- cards and overlays (HTML → PNG) -----------------------------------------------------------
const CHAPTERS = [
  {
    id: "account",
    title: "Konto anlegen",
    text: "Auf unserer Seite registrieren und die 7 Tage Testphase starten.",
  },
  {
    id: "box",
    title: "Box starten",
    text: "Name und Standort wählen. Die Box wird in wenigen Minuten eingerichtet.",
  },
  {
    id: "ai",
    title: "KI verbinden",
    text: "Als erstes das Claude Konto verbinden. Damit kann Hermes dich durch den Rest führen.",
  },
  {
    id: "guide",
    title: "Setup mit Hermes",
    text: "Erzähl kurz, woran du arbeitest. Hermes schlägt Werkzeuge vor, verbindet Konten und installiert alles.",
  },
  {
    id: "pair",
    title: "Handy koppeln",
    text: "QR Code scannen, Agentbox UI öffnet sich auf dem Handy. Ende zu Ende verschlüsselt über iroh.",
  },
  {
    id: "mac",
    title: "Mac verbinden",
    text: "Ein Befehl im Terminal, dann läuft die Agentbox UI lokal im Browser.",
  },
]
const extra = `
  .badge { top: auto; right: auto; bottom: 22px; left: 22px; padding: 8px 16px; font-size: 19px; }
  .note { font-size: 26px; color: #fde68a; margin-top: 48px; }
  .stage { width: 100%; height: 100%; position: relative; background: radial-gradient(1200px 700px at 20% 10%, #312e81 0%, #111827 55%, #09090b 100%); color: #f4f4f5; }
  .stage .text { position: absolute; left: 140px; top: 270px; width: 560px; }
  .stage h2 { font-size: 64px; font-weight: 700; letter-spacing: -.02em; line-height: 1.05; }
  .stage p { font-size: 30px; }
  .bezel { position: absolute; border-radius: 46px; box-shadow: 0 0 0 20px #18181b, 0 0 0 22px #3f3f46, 0 30px 80px 20px rgba(0,0,0,.5); }
`
// Phone screen: the 390x844 recording scaled to 0.94.
const PHONE = { x: 860, y: 54, w: 366, h: 792 }

async function renderCards() {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
  const page = await browser.newPage({ viewport: { width: W, height: H } })
  const shot = async (name: string, body: string, transparent = false) => {
    await page.setContent(
      `<html><head><style>${style}${extra}</style></head><body${transparent ? ' style="background:transparent"' : ""}>${body}</body></html>`,
    )
    await page.screenshot({ path: join(work, `${name}.png`), omitBackground: transparent })
  }
  await shot(
    "intro",
    `<div class="card">${logo}<h1>Vom Konto bis zum<br>Chat auf dem Handy</h1><p>So sieht der Weg aus: Konto anlegen, Box starten, mit Hermes einrichten, Handy und Mac verbinden.</p><div class="note">Website und Cloud Panel sind ein Konzept. Die Box UI ist echt, läuft hier aber mit Testdaten.</div></div>`,
  )
  for (const [i, c] of CHAPTERS.entries())
    await shot(
      `chapter-${c.id}`,
      `<div class="card">${logo}<div class="n">Schritt ${i + 1} von ${CHAPTERS.length}</div><h1>${c.title}</h1><p>${c.text}</p></div>`,
    )
  await shot(
    "outro",
    `<div class="card">${logo}<h1>Deine Box.<br>Überall dabei.</h1><p>Self Host kostenlos auf der eigenen VM, oder als gehostete Box.</p><div class="small">github.com/MaxGierlachowski/agentbox</div></div>`,
  )
  for (const [name, text] of [
    ["concept", "Konzept"],
    ["terminal", "Terminal nachgestellt"],
    ["mock", "Echte Box UI · Testdaten"],
    ["demo", "Agentbox UI · Demo Daten"],
  ])
    await shot(`badge-${name}`, `<div class="badge">${text}</div>`, true)
  await shot(
    "phone-bg",
    `<div class="stage"><div class="text">${logo}<h2>Agentbox UI<br>auf dem Handy</h2><p>Neuen Chat starten, Freigaben unterwegs bestätigen.</p></div></div>`,
  )
  await shot(
    "phone-fg",
    `<div class="bezel" style="left:${PHONE.x}px;top:${PHONE.y}px;width:${PHONE.w}px;height:${PHONE.h}px"></div><div class="badge">Agentbox UI · Demo Daten</div>`,
    true,
  )
  await browser.close()
}

// ---- ffmpeg pieces ------------------------------------------------------------------------------
let n = 0
const clip = () => join(work, `${String(n++).padStart(3, "0")}.mp4`)
const ff = (args: string[]) => $`ffmpeg -v error -y ${args}`
const png = (name: string) => join(work, `${name}.png`)

async function card(name: string, seconds: number) {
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
    `fps=${FPS},${fade}`,
    ...ENC,
    out,
  ])
  return out
}

/** A stretch of a desktop recording with a badge; `factor` speeds it up. */
async function piece(rec: string, from: number, to: number, badge: string, factor = 1) {
  const out = clip()
  await ff([
    ...[
      "-ss",
      from.toFixed(3),
      "-to",
      to.toFixed(3),
      "-i",
      join(OUT, `${rec}.webm`),
      "-i",
      png(`badge-${badge}`),
    ],
    "-filter_complex",
    `[0:v]setpts=(PTS-STARTPTS)/${factor},fps=${FPS}[v];[v][1:v]overlay=0:0`,
    ...ENC,
    out,
  ])
  return out
}

/** The phone recording inside a phone frame. */
async function phone(from: number, to: number) {
  const out = clip()
  await ff([
    ...["-loop", "1", "-i", png("phone-bg"), "-ss", from.toFixed(3), "-to", to.toFixed(3)],
    ...["-i", join(OUT, "phone.webm"), "-loop", "1", "-i", png("phone-fg")],
    "-filter_complex",
    `[1:v]setpts=PTS-STARTPTS,fps=${FPS},scale=${PHONE.w}:${PHONE.h}[p];[0:v][p]overlay=${PHONE.x}:${PHONE.y}:shortest=1[v];[v][2:v]overlay=0:0:shortest=1`,
    ...ENC,
    out,
  ])
  return out
}

async function concat(parts: string[], out: string) {
  const list = join(work, "list.txt")
  await writeFile(list, parts.map((p) => `file '${p}'`).join("\n"))
  await ff([
    ...[
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      list,
      "-f",
      "lavfi",
      "-i",
      "anullsrc=r=48000:cl=stereo",
    ],
    ...["-c:v", "copy", "-c:a", "aac", "-shortest", "-movflags", "+faststart", out],
  ])
}

// ---- the cut ------------------------------------------------------------------------------------
await renderCards()
const parts = [await card("intro", 5)]
const desktop = (id: string, badge: string, factor = 1) => {
  const s = span("desktop", id)
  return piece("desktop", s.from, s.to, badge, factor)
}
parts.push(await card("chapter-account", 3.2), await desktop("account", "concept"))
parts.push(await card("chapter-box", 3.2), await desktop("box", "concept"))
parts.push(await card("chapter-ai", 3.2), await desktop("ai", "mock", 1.3))
parts.push(await card("chapter-guide", 3.2), await desktop("guide", "mock", 1.3))
const pair = span("desktop", "pair")
const ph = span("phone", "phone")
parts.push(
  await card("chapter-pair", 3.2),
  await piece("desktop", pair.from, pair.to, "mock"),
  await phone(ph.from, ph.to),
)
const term = span("mac", "mac")
const ui = span("mac", "mac-ui")
parts.push(
  await card("chapter-mac", 3.2),
  await piece("mac", term.from, term.to, "terminal"),
  await piece("mac", ui.from, ui.to, "demo"),
)
parts.push(await card("outro", 4))
await concat(parts, join(OUT, "agentbox-journey.mp4"))
console.log(`→ ${join(OUT, "agentbox-journey.mp4")}`)
