import { expect, type Page } from "@playwright/test"

export const MOCK = `http://127.0.0.1:${process.env.MOCK_PORT ?? 7799}`

type Preset = "fresh" | "claimed" | "connected" | "onboarded" | "team"

export async function reset(page: Page, preset: Preset, options: { cloudOwner?: boolean } = {}) {
  const res = await page.request.post(`${MOCK}/__mock/reset`, { data: { preset, ...options } })
  expect(res.ok()).toBe(true)
}

/** Fills in the login that is on the screen. */
export async function enterPassword(
  page: Page,
  login = "ada@example.org",
  password = "correct-horse-battery-staple",
) {
  await page.getByLabel("Mail address or username").fill(login)
  await page.getByLabel("Password", { exact: true }).fill(password)
  await page.getByRole("button", { name: "Sign in" }).click()
}

/** A claimed box sends every page to the login first. */
export async function signIn(page: Page) {
  await page.goto("/login/")
  await enterPassword(page)
  await page.waitForURL(/\/(hermes|repair)\//)
}

/** Without the form: somebody without a password, or anybody of the preset `team`. */
export async function signInAs(page: Page, person = "person_ada") {
  const res = await page.request.post("/__mock/as", { data: { person } })
  expect(res.ok()).toBe(true)
}
