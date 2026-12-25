import { expect, type Page, test } from "@playwright/test"
import { expectNoAxeViolations, holdForward, saveBox, signUp } from "./helpers"

test.describe.configure({ mode: "serial" })

const PUBLIC = ["/login", "/login?error=expired", "/signup", "/does-not-exist"]

async function settle(page: Page) {
  await page.waitForLoadState("networkidle")
  // Let entry animations finish before measuring contrast.
  await page.waitForTimeout(400)
}

test("public pages have no axe violations", async ({ page }) => {
  await holdForward(page)
  for (const path of PUBLIC) {
    await page.goto(path)
    await settle(page)
    await expectNoAxeViolations(page)
  }
})

test("panel pages have no axe violations", async ({ page }) => {
  await signUp(page)
  await settle(page)
  await expectNoAxeViolations(page)
  const { boxId } = await saveBox(page)
  await settle(page)
  await expectNoAxeViolations(page)
  for (const path of [
    "/boxes",
    "/templates",
    "/team",
    "/billing",
    "/account",
    `/boxes/provisioning?id=${boxId}`,
  ]) {
    await page.goto(path)
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible()
    await settle(page)
    await expectNoAxeViolations(page)
  }
  // The delete dialog
  await page.goto("/boxes")
  await page.getByRole("button", { name: "Delete box" }).click()
  await expect(page.getByRole("dialog")).toBeVisible()
  await settle(page)
  await expectNoAxeViolations(page)
})

test("reduced motion turns off shimmer and beams", async ({ browser }) => {
  const context = await browser.newContext({ reducedMotion: "reduce" })
  const page = await context.newPage()
  await holdForward(page)
  await page.goto("/signup")
  const shine = page.locator(".stage-shine").first()
  await expect(shine).toBeHidden()
  const beam = await page
    .locator(".stage-beam")
    .first()
    .evaluate((el) => getComputedStyle(el, "::before").animationName)
  expect(beam).toBe("none")
  await context.close()
})

test("keyboard: tab reaches the signup action with a visible focus ring", async ({ page }) => {
  await holdForward(page)
  await page.goto("/signup")
  const action = page.getByRole("link", { name: "Create account" })
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press("Tab")
    if (await action.evaluate((el) => el === document.activeElement)) break
  }
  await expect(action).toBeFocused()
  const focused = await action.evaluate((el) => getComputedStyle(el).boxShadow)
  await action.evaluate((el) => (el as HTMLElement).blur())
  const blurred = await action.evaluate((el) => getComputedStyle(el).boxShadow)
  expect(focused).not.toBe(blurred)
})
