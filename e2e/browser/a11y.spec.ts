import { AxeBuilder } from "@axe-core/playwright"
import { expect, type Page, test } from "@playwright/test"

const MOCK = `http://127.0.0.1:${process.env.MOCK_PORT ?? 7799}`

async function violations(page: Page, path: string) {
  await page.goto(path)
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible()
  await page.waitForLoadState("networkidle")
  // Let entry animations finish before measuring contrast.
  await page.waitForTimeout(400)
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"])
    .analyze()
  return violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)
}

const PAGES = {
  fresh: ["/setup/"],
  claimed: ["/onboarding/"],
  connected: [
    "/onboarding/",
    "/onboarding/?step=apply",
    "/onboarding/?step=repos",
    "/onboarding/?step=accounts",
  ],
  onboarded: ["/", "/toolkit/", "/agents/", "/devices/", "/runs/", "/settings/"],
}

for (const [preset, paths] of Object.entries(PAGES)) {
  test(`a11y: ${preset} box has no axe violations`, async ({ page }) => {
    const res = await page.request.post(`${MOCK}/__mock/reset`, { data: { preset } })
    expect(res.ok()).toBe(true)
    if (preset === "connected") {
      await page.goto("/login/")
      await page.getByLabel("Password", { exact: true }).fill("correct-horse-battery-staple")
      await page.getByRole("button", { name: "Sign in" }).click()
      await expect(page).not.toHaveURL(/login/)
    }
    for (const path of paths) expect.soft(await violations(page, path), path).toEqual([])
  })
}
