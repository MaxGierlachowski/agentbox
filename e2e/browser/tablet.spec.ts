/// <reference lib="dom" />
import { expect, type Page, test } from "@playwright/test"
import { signIn } from "./sign-in"

const MOCK = `http://127.0.0.1:${process.env.MOCK_PORT ?? 7799}`

/** iPad mini, 11" and 13", upright and on the side, and half of a split screen. */
const SIZES = [
  { width: 507, height: 1112 },
  { width: 744, height: 1133 },
  { width: 834, height: 1194 },
  { width: 1024, height: 1366 },
  { width: 1194, height: 834 },
  { width: 1366, height: 1024 },
]
const PAGES = {
  fresh: ["/setup/"],
  claimed: ["/onboarding/"],
  onboarded: ["/", "/devices/", "/desktop/", "/runs/", "/toolkit/", "/agents/", "/settings/"],
}

/** What sticks out of the screen on the right, and lists that only fit by scrolling sideways. */
const tooWide = (page: Page) =>
  page.evaluate(() => {
    const width = document.documentElement.clientWidth
    const clipped = (el: Element | null): boolean =>
      !!el &&
      el !== document.body &&
      (getComputedStyle(el).overflowX !== "visible" || clipped(el.parentElement))
    const sideways = Array.from(document.querySelectorAll("[data-slot=table-container]"))
      .filter((el) => width >= 744 && el.scrollWidth > el.clientWidth + 1)
      .map(() => "table scrolls sideways")
    const wide = Array.from(document.querySelectorAll("body *"))
      .filter((el) => el.getBoundingClientRect().right > width + 1 && !clipped(el))
      .map((el) => `${el.tagName}.${String(el.getAttribute("class")).slice(0, 60)}`)
      .slice(0, 5)
    return [...sideways, ...wide]
  })

for (const [preset, paths] of Object.entries(PAGES)) {
  test(`tablet: ${preset} box fits every iPad size`, async ({ page }, info) => {
    test.skip(info.project.name !== "mobile", "touch only")
    const res = await page.request.post(`${MOCK}/__mock/reset`, { data: { preset } })
    expect(res.ok()).toBe(true)
    if (preset !== "fresh") await signIn(page)
    for (const size of SIZES) {
      await page.setViewportSize(size)
      for (const path of paths) {
        const at = `${path} at ${size.width}`
        await page.goto(path)
        await page.waitForLoadState("networkidle")
        expect(new URL(page.url()).pathname).toBe(path)
        expect.soft(await tooWide(page), at).toEqual([])
        const scroll = await page.evaluate(() => document.documentElement.scrollWidth)
        expect.soft(scroll, at).toBeLessThanOrEqual(size.width)
        const zooming = await page
          .locator("input:visible, textarea:visible")
          .evaluateAll(
            (els) => els.filter((el) => parseFloat(getComputedStyle(el).fontSize) < 16).length,
          )
        expect.soft(zooming, `fields Safari zooms into, ${at}`).toBe(0)
        if (process.env.SHOTS)
          await page.screenshot({
            path: `${process.env.SHOTS}/${preset}${path.replaceAll("/", "_")}${size.width}.png`,
            fullPage: true,
          })
      }
    }
  })
}
