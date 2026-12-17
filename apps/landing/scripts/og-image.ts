// Renders public/og.png (1200x630) for social cards. Run after changing the copy or brand:
//   bun scripts/og-image.ts
// Uses the Playwright Chromium (CHROME_PATH, else Playwright's own) and the self-hosted Geist.
import { join } from "node:path"
import { deflateSync } from "node:zlib"
import { chromium } from "@playwright/test"

const appDir = join(import.meta.dir, "..")
const font = Buffer.from(
  await Bun.file(join(appDir, "public/fonts/geist-latin.woff2")).arrayBuffer(),
)

const html = `<!doctype html><html><head><style>
@font-face { font-family: Geist; src: url(data:font/woff2;base64,${font.toString("base64")}) format("woff2"); font-weight: 100 900; }
* { margin: 0; box-sizing: border-box; }
body { width: 1200px; height: 630px; overflow: hidden; font-family: Geist, sans-serif; color: #fafafa;
  background:
    radial-gradient(700px 420px at 85% 0%, rgba(124,122,255,.30), transparent 70%),
    radial-gradient(520px 360px at 0% 100%, rgba(16,185,129,.10), transparent 70%),
    #09090b; }
.grid { position: absolute; inset: 0;
  background-image: linear-gradient(rgba(255,255,255,.035) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,.035) 1px, transparent 1px);
  background-size: 48px 48px; mask-image: radial-gradient(80% 90% at 60% 20%, #000 30%, transparent 80%); }
.wrap { position: relative; padding: 76px 84px; height: 100%; display: flex; flex-direction: column; }
.brand { display: flex; align-items: center; gap: 16px; font-size: 34px; font-weight: 650; letter-spacing: -.02em; }
.mark { width: 56px; height: 56px; border-radius: 15px; display: grid; place-items: center;
  background: linear-gradient(140deg, #8f8dff, #4f39f6); box-shadow: inset 0 1px 0 rgba(255,255,255,.3), 0 10px 36px -8px rgba(124,122,255,.6); }
h1 { margin-top: auto; font-size: 76px; line-height: 1.03; font-weight: 680; letter-spacing: -.04em; max-width: 960px; }
h1 span { color: #a3a1ff; }
p { margin-top: 26px; font-size: 26px; color: #9f9fa9; }
</style></head><body><div class="grid"></div><div class="wrap">
<div class="brand"><div class="mark"><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg></div>agentbox</div>
<h1>AI that does the work,<br><span>not just the talking.</span></h1>
<p>Your own AI operator on a private server · 7 days free</p>
</div></body></html>`

const browser = await chromium.launch(
  process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {},
)
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } })
await page.setContent(html)
await page.evaluate(() => document.fonts.ready)
// Raw pixels with every channel snapped to a step of STEP: the smooth glows otherwise defeat
// PNG compression. The step is invisible on this dark artwork. Encoded below as RGB with
// per-row filters and zlib level 9: ~80 KB instead of ~150 KB for Chrome's own PNG.
const STEP = 4
const shot = await page.screenshot({ type: "png" })
const rgba = Buffer.from(
  await page.evaluate(
    async (src) => {
      const img = new Image()
      img.src = src
      await img.decode()
      const canvas = document.createElement("canvas")
      canvas.width = img.width
      canvas.height = img.height
      const ctx = canvas.getContext("2d") as CanvasRenderingContext2D
      ctx.drawImage(img, 0, 0)
      const { data } = ctx.getImageData(0, 0, img.width, img.height)
      let bin = ""
      for (let i = 0; i < data.length; i += 0x8000)
        bin += String.fromCharCode(...data.subarray(i, i + 0x8000))
      return btoa(bin)
    },
    `data:image/png;base64,${shot.toString("base64")}`,
  ),
  "base64",
)
await browser.close()

const W = 1200
const H = 630
const stride = W * 3
const raw = Buffer.alloc((stride + 1) * H)
let prev = Buffer.alloc(stride)
for (let y = 0; y < H; y++) {
  const row = Buffer.alloc(stride)
  for (let x = 0; x < W; x++)
    for (let c = 0; c < 3; c++)
      row[x * 3 + c] = Math.min(255, Math.round(rgba[(y * W + x) * 4 + c] / STEP) * STEP)
  // Pick the PNG filter with the smallest sum of absolute residuals.
  let best = Buffer.alloc(0)
  let bestType = 0
  let bestCost = Number.POSITIVE_INFINITY
  for (let type = 0; type < 5; type++) {
    const out = Buffer.alloc(stride)
    let cost = 0
    for (let i = 0; i < stride; i++) {
      const a = i >= 3 ? row[i - 3] : 0
      const b = prev[i]
      const c = i >= 3 ? prev[i - 3] : 0
      const p = a + b - c
      const pa = Math.abs(p - a)
      const pb = Math.abs(p - b)
      const pc = Math.abs(p - c)
      const pred = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][type]
      const v = (row[i] - pred) & 0xff
      out[i] = v
      cost += v < 128 ? v : 256 - v
    }
    if (cost < bestCost) {
      bestCost = cost
      best = out
      bestType = type
    }
  }
  raw[y * (stride + 1)] = bestType
  best.copy(raw, y * (stride + 1) + 1)
  prev = row
}

const chunk = (type: string, data: Buffer) => {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, "ascii"), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(Bun.hash.crc32(body))
  return Buffer.concat([len, body, crc])
}
const ihdr = Buffer.alloc(13)
ihdr.writeUInt32BE(W, 0)
ihdr.writeUInt32BE(H, 4)
ihdr.set([8, 2, 0, 0, 0], 8) // 8 bit, truecolor RGB
const file = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
])
const out = join(appDir, "public/og.png")
await Bun.write(out, file)
console.log(`${out} (${file.length} bytes)`)
