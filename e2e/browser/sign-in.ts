import { expect, type Page } from "@playwright/test"

export const MOCK = `http://127.0.0.1:${process.env.MOCK_PORT ?? 7799}`

type Preset = "fresh" | "claimed" | "connected" | "onboarded" | "team"

export async function reset(page: Page, preset: Preset, options: { cloudOwner?: boolean } = {}) {
  const res = await page.request.post(`${MOCK}/__mock/reset`, { data: { preset, ...options } })
  expect(res.ok()).toBe(true)
}

/** Fills in the login that is on the screen. */
export async function enterPassword(page: Page) {
  await page.getByLabel("Password", { exact: true }).fill("correct-horse-battery-staple")
  await page.getByRole("button", { name: "Sign in" }).click()
}

/** A claimed box sends every page to the login first. */
export async function signIn(page: Page) {
  await page.goto("/login/")
  await enterPassword(page)
  await page.waitForURL(/\/(hermes|repair)\//)
}
