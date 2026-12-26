import { expect, test } from "@playwright/test"
import { enterPassword, reset, signIn } from "./sign-in"

/** Every address the old console had, and the settings page of Agentbox that took its place. */
const MOVED = {
  "/agents/": "agents",
  "/desktop/": "browser",
  "/devices/": "devices",
  "/devices/?pair=1": "devices",
  "/runs/": "health",
  "/settings/": "overview",
  "/settings/#account": "about",
  "/settings/#ai": "ai",
  "/settings/#cloud": "overview",
  "/settings/#data": "data",
  "/settings/#doctor": "health",
  "/settings/#setup": "overview",
  "/settings/#template": "data",
  "/toolkit/": "skills",
  "/onboarding/": "overview",
  "/onboarding/?step=accounts": "apps",
  "/onboarding/?step=agents": "agents",
  "/onboarding/?step=ai&from=agentbox": "ai",
  "/onboarding/?step=apply": "overview",
  "/onboarding/?step=browser": "browser",
  "/onboarding/?step=repos": "code",
  "/onboarding/?step=role": "bot",
  "/onboarding/?step=soul": "bot",
  "/onboarding/?step=toolkit": "skills",
}

test("every old address leads to its new place", async ({ page }) => {
  await reset(page, "onboarded")
  await signIn(page)
  await expect(page).toHaveURL(/\/hermes\/$/)
  for (const [from, section] of Object.entries(MOVED)) {
    await page.goto(from)
    await page.waitForURL("**/hermes/**")
    expect(page.url(), from).toMatch(new RegExp(`/hermes/settings\\?section=${section}$`))
  }
})

test("before the setup is finished they lead to the chat with Ace, pairing stays open", async ({
  page,
}) => {
  await reset(page, "claimed")
  await signIn(page)
  await expect(page).toHaveURL(/\/hermes\/setup$/)
  for (const from of ["/onboarding/", "/onboarding/?step=ai", "/settings/#ai", "/toolkit/"]) {
    await page.goto(from)
    await expect(page, from).toHaveURL(/\/hermes\/setup$/)
  }
  await page.goto("/devices/?pair=1")
  await expect(page).toHaveURL(/section=devices$/)
})

test("the sign in keeps the whole address", async ({ page }) => {
  await reset(page, "onboarded")
  await page.goto("/settings/#data")
  await expect(page).toHaveURL(/\/login\//)
  await enterPassword(page)
  await expect(page).toHaveURL(/section=data$/)
})
