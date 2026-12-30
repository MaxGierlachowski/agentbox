import { createHash, randomBytes } from "node:crypto"
import { type APIRequestContext, expect, test } from "@playwright/test"
import { completeMockLogto, expectNoAxeViolations, freshContext, shot, uniqueName } from "./helpers"

/** What the app does before it opens the browser. */
async function startInApp(request: APIRequestContext) {
  const verifier = randomBytes(32).toString("base64url")
  const challenge = createHash("sha256").update(verifier).digest("base64url")
  const device = { irohId: randomBytes(32).toString("hex"), name: "Grace's iPhone", kind: "phone" }
  const res = await request.post("/api/signin/start", { data: { device, challenge } })
  const { id, code, url } = await res.json()
  const finish = () => request.post("/api/signin/finish", { data: { id, verifier } })
  return { code: code as string, path: url.slice(new URL(url).origin.length) as string, finish }
}

test("somebody signs in for the app in the browser", async ({ page, request }) => {
  await freshContext(page.context())
  const { code, path, finish } = await startInApp(request)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(path)
  const email = `${uniqueName("grace")}@example.com`
  await completeMockLogto(page, email, "Grace Hopper")
  await expect(page.getByText("New device: Grace's iPhone")).toBeVisible()
  await expect(page.getByText(`Signed in as ${email}.`)).toBeVisible()
  await expectNoAxeViolations(page)
  await shot(page, "connect-phone.png", true)

  const field = page.getByLabel("Code from the app")
  await field.fill(code === "0000" ? "1111" : "0000")
  await page.getByRole("button", { name: "Confirm" }).click()
  await expect(page.getByText("This is not the code the app shows.")).toBeVisible()
  expect((await finish()).status()).toBe(202)
  await field.fill(code)
  await page.getByRole("button", { name: "Confirm" }).click()
  await expect(page.getByRole("heading", { name: "You are signed in" })).toBeVisible()
  await expectNoAxeViolations(page)
  await shot(page, "connect-done.png")
  expect(await (await finish()).json()).toEqual({ person: { name: "Grace Hopper" }, boxes: [] })

  await page.reload()
  await expect(page.getByRole("heading", { name: "Start again in the app" })).toBeVisible()
  await expectNoAxeViolations(page)
})
