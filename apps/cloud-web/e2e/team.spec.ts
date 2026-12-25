import { expect, test } from "@playwright/test"
import {
  completeMockLogto,
  expectNoAxeViolations,
  freshContext,
  saveBox,
  shot,
  signUp,
  uniqueName,
} from "./helpers"

test("invite a colleague, who joins, sees the boxes and is removed again", async ({
  page,
  browser,
}) => {
  await signUp(page)
  const { name } = await saveBox(page)
  await page.goto("/team")
  const colleague = `${uniqueName("grace")}@example.com`
  await page.getByLabel("Email address").fill("nope")
  await page.getByRole("button", { name: "Invite", exact: true }).click()
  await expect(page.getByText("Enter a valid email address.")).toBeVisible()
  await page.getByLabel("Email address").fill(colleague)
  await page.getByRole("button", { name: "Invite", exact: true }).click()
  await expect(page.getByText(/Send them the link/)).toBeVisible()
  await expect(page.getByText(/Invited as member/)).toBeVisible()
  await expectNoAxeViolations(page)
  await shot(page, "team-owner.png", true)

  const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const phone = await context.newPage()
  await freshContext(context)
  await phone.goto("/signup")
  await completeMockLogto(phone, colleague, "Grace Hopper")
  // An invited person lands on the invitation, not on an order form.
  await expect(phone).toHaveURL(/\/team$/)
  await expectNoAxeViolations(phone)
  await shot(phone, "team-invited-phone.png")
  await phone.getByRole("button", { name: "Join team Ada Lovelace team" }).click()
  await expect(phone).toHaveURL(/\/boxes$/)
  await expect(phone.getByRole("heading", { name })).toBeVisible()
  await expect(phone.getByRole("button", { name: "Delete box" })).toHaveCount(0)
  await expect(phone.getByRole("link", { name: "Billing" })).toHaveCount(0)
  await shot(phone, "team-member-phone.png")

  // A box can be kept from a member and opened to them again.
  await page.goto("/boxes")
  await page.getByRole("button", { name: "Access" }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel("Only admins and the people I choose").check()
  await expect(dialog.getByLabel("Grace Hopper")).not.toBeChecked()
  await expectNoAxeViolations(page)
  await shot(page, "box-access.png")
  await dialog.getByRole("button", { name: "Save" }).click()
  await expect(dialog).toBeHidden()
  await phone.reload()
  await expect(phone.getByText(/has no box for you yet/)).toBeVisible()
  await page.getByRole("button", { name: "Limited access" }).click()
  await dialog.getByLabel("Grace Hopper").check()
  await dialog.getByRole("button", { name: "Save" }).click()
  await expect(dialog).toBeHidden()
  await phone.reload()
  await expect(phone.getByRole("heading", { name })).toBeVisible()
  await page.goto("/team")

  // Their own team is one choice away.
  await phone.getByLabel("Team", { exact: true }).selectOption({ label: "Grace Hopper team" })
  await expect(phone.getByRole("heading", { name: "No box yet" })).toBeVisible()
  await phone.getByLabel("Team", { exact: true }).selectOption({ label: "Ada Lovelace team" })
  await expect(phone.getByRole("heading", { name })).toBeVisible()

  await page.reload()
  await page.getByLabel(`Role of ${colleague}`).selectOption("admin")
  await phone.reload()
  await expect(phone.getByRole("link", { name: "Billing" })).toBeVisible()
  await page.getByRole("button", { name: `Remove ${colleague}` }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Remove" }).click()
  await expect(page.getByLabel(`Role of ${colleague}`)).toHaveCount(0)
  await page.reload()
  await expect(page.getByText("Ada Lovelace removed Grace Hopper")).toBeVisible()
  await expect(page.getByText("Grace Hopper joined the team")).toBeVisible()
  await expectNoAxeViolations(page)
  await shot(page, "team-activity.png", true)
  await phone.goto("/boxes")
  await expect(phone.getByRole("heading", { name: "No box yet" })).toBeVisible()
  await context.close()
})
