import { AxeBuilder } from "@axe-core/playwright"
import { expect, type Page, test } from "@playwright/test"
import { enterPassword, reset, signIn } from "./sign-in"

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
  onboarded: ["/setup/", "/login/", "/reset/", "/repair/", "/away/"],
  team: [
    "/join/#invite=demo-invite-for-tom",
    "/join/#invite=demo-invite-expired",
    "/reset/#code=demo-reset-for-jonas",
  ],
} as const

for (const [preset, paths] of Object.entries(PAGES)) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`a11y: ${preset} box has no axe violations, ${colorScheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme })
      await reset(page, preset as keyof typeof PAGES)
      if (preset !== "fresh") await signIn(page)
      for (const path of paths) {
        expect.soft(await violations(page, path), path).toEqual([])
        // Otherwise only the login would have been looked at.
        expect(new URL(page.url()).pathname).toBe(path.split("#")[0])
      }
    })
  }
}

test("a11y: why a sign-in failed has enough contrast", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" })
  await reset(page, "onboarded")
  await page.goto("/login/")
  await enterPassword(page, "ada@example.org", "not the password")
  await expect(page.getByRole("alert").filter({ hasText: /\w/ })).toBeVisible()
  await page.waitForTimeout(400)
  const { violations } = await new AxeBuilder({ page }).withRules("color-contrast").analyze()
  expect(violations.flatMap((v) => v.nodes.map((n) => n.failureSummary))).toEqual([])
})
