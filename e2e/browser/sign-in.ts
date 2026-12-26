import type { Page } from "@playwright/test"

/** A claimed box sends every page to the login first. */
export async function signIn(page: Page) {
  await page.goto("/login/")
  await page.getByLabel("Password", { exact: true }).fill("correct-horse-battery-staple")
  await page.getByRole("button", { name: "Sign in" }).click()
  await page.waitForURL((url) => !url.pathname.startsWith("/login"))
}
