import { execFileSync } from "node:child_process"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import AxeBuilder from "@axe-core/playwright"
import { type BrowserContext, expect, type Page } from "@playwright/test"

/**
 * The control plane rate limits signups per client IP (5 per hour). Locally every request comes
 * from "unknown", so each test context claims its own address via cf-connecting-ip.
 */
export async function freshContext(context: BrowserContext) {
  const ip = `10.${rand(255)}.${rand(255)}.${rand(254) + 1}`
  await context.setExtraHTTPHeaders({ "cf-connecting-ip": ip })
}
const rand = (n: number) => Math.floor(Math.random() * n)

export const uniqueName = (prefix = "e2e") => `${prefix}-${Date.now().toString(36)}${rand(1000)}`

/**
 * The dev server's mock Logto (apps/cloud/src/auth/mock-idp.ts): a small form that signs in any
 * email without a password, standing in for the Logto sign in page.
 */
export async function completeMockLogto(page: Page, email: string, name?: string) {
  await expect(page).toHaveURL(/\/__mock-logto\/oidc\/auth\?/)
  await page.getByLabel("Email").fill(email)
  if (name) await page.getByLabel("Name").fill(name)
  await page.getByRole("button", { name: "Continue as this user" }).click()
}

/** /signup forwards to the sign up form once it knows that nobody is signed in: hold it there. */
export const holdForward = (page: Page) => page.route("**/api/auth/session", (r) => r.abort())

/** Signs up a new account through the mock Logto; ends on /new. */
export async function signUp(page: Page, name = "Ada Lovelace") {
  await freshContext(page.context())
  const email = `${uniqueName("ada")}@example.com`
  // Leads straight to the sign up form.
  await page.goto("/signup")
  await completeMockLogto(page, email, name)
  await expect(page).toHaveURL(/\/new$/)
  return { email }
}

/** Configures a box on /new and saves it without checkout (billing is not configured in dev). */
export async function saveBox(page: Page, name = uniqueName("box")) {
  await page.getByLabel("Name", { exact: true }).fill(name)
  await expect(page.getByText("Available", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Save box for later" }).click()
  await expect(page).toHaveURL(/\/new\?box=/)
  const boxId = new URL(page.url()).searchParams.get("box") ?? ""
  expect(boxId).not.toBe("")
  return { name, boxId }
}

export function startTrial(boxId: string) {
  execFileSync("bun", [fileURLToPath(new URL("./start-trial.ts", import.meta.url)), boxId], {
    stdio: "pipe",
  })
}

/** A dialog that still fades in has too little contrast. Waits for what ends by itself. */
async function animationsDone(page: Page) {
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .filter((a) => a.timeline instanceof DocumentTimeline)
      .every((a) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity),
  )
}

export async function expectNoAxeViolations(page: Page) {
  await animationsDone(page)
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"])
    .analyze()
  const summary = results.violations.map(
    (v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
  )
  expect(summary, `axe on ${page.url()}`).toEqual([])
}

export async function shot(page: Page, file: string, fullPage = false) {
  const dir = process.env.SHOTS_DIR
  if (!dir) return
  await page.waitForTimeout(300)
  await page.screenshot({ path: join(dir, file), fullPage })
}
