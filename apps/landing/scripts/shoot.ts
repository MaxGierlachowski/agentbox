// Takes the product pictures of the home page from the built demo: `bun run build && bun scripts/shoot.ts`,
// with CHROME_PATH when Playwright has no browser of its own.
import { join } from "node:path"
import { chromium } from "@playwright/test"
import { DEMO_URL } from "../src/lib/site"

process.env.LANDING_PORT = "4411"
await import("../tests/serve")

const VIEWS = {
  desktop: { width: 1440, height: 860 },
  phone: { width: 390, height: 780 },
}
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
for (const [name, viewport] of Object.entries(VIEWS)) {
  const page = await browser.newPage({ viewport, colorScheme: "dark", deviceScaleFactor: 2 })
  await page.goto(`http://127.0.0.1:4411${DEMO_URL}`)
  await page.getByText("Allow once").filter({ visible: true }).first().waitFor()
  await page.addStyleTag({ content: "#demo-bar { display: none !important }" })
  await page.waitForTimeout(1000)
  const file = join(import.meta.dir, `../src/assets/app-${name}.png`)
  await page.screenshot({ path: file })
  console.log(file)
}
await browser.close()
process.exit()
