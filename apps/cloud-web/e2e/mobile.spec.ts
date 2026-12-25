import { expect, test } from "@playwright/test"
import { holdForward, saveBox, signUp } from "./helpers"

test.use({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true })

test("every page fits 360 px without horizontal scrolling", async ({ page }) => {
  const fits = async () => {
    await page.waitForLoadState("networkidle")
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    const wide = await page.evaluate(() =>
      [...document.querySelectorAll("body *")]
        .filter((el) => el.getBoundingClientRect().right > document.documentElement.clientWidth + 1)
        .slice(0, 5)
        .map((el) => `${el.tagName}.${el.className}`.slice(0, 120)),
    )
    expect(overflow, `${page.url()} ${wide.join(" | ")}`).toBeLessThanOrEqual(0)
  }
  await holdForward(page)
  for (const path of ["/login", "/signup", "/does-not-exist"]) {
    await page.goto(path)
    await fits()
  }
  await page.unroute("**/api/auth/session")
  await signUp(page)
  await fits()
  const { boxId } = await saveBox(page)
  await fits()
  for (const path of ["/boxes", "/billing", "/account", `/boxes/provisioning?id=${boxId}`]) {
    await page.goto(path)
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible()
    await fits()
  }
})
