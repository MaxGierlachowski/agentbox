import { expect, test } from "@playwright/test"
import { expectNoAxeViolations, shot, signUp } from "./helpers"

test("customize a ready made template and order a box with it", async ({ page }) => {
  await signUp(page)
  await page.goto("/templates")
  await expect(page.getByText("None yet.", { exact: false })).toBeVisible()
  await shot(page, "templates.png", true)

  await page.getByRole("button", { name: "New template" }).click()
  await page.getByRole("button", { name: "Save template" }).click()
  await expect(page.getByText("Enter a name.")).toBeVisible()
  await expect(page.getByText("Pick at least one.")).toBeVisible()
  await page.getByRole("button", { name: "Cancel" }).click()

  await page.getByRole("button", { name: "Customize Finance" }).click()
  await page.getByLabel("Name").fill("Monthly close")
  await expectNoAxeViolations(page)
  await shot(page, "template-editor.png", true)
  await page.getByRole("button", { name: "Save template" }).click()
  await expect(page.getByRole("button", { name: "Edit Monthly close" })).toBeVisible()

  await page.getByRole("link", { name: "Use for a new box: Monthly close" }).click()
  await expect(page).toHaveURL(/\/new\?template=/)
  await expect(page.getByText("Monthly close")).toBeVisible()
  await page.getByRole("button", { name: "Choose a template" }).click()
  await expect(page.getByRole("radio", { name: /Monthly close/ })).toBeChecked()
  await expectNoAxeViolations(page)
  await shot(page, "template-order.png", true)
  await page.getByText("Research", { exact: true }).click()
  await expect(page.getByText("Available", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: /Save/ }).click()
  await expect(page.getByText(/Your box is saved/)).toBeVisible()
  await page.reload()
  await expect(page.getByText("Research")).toBeVisible()

  await page.goto("/templates")
  await page.getByRole("button", { name: "Delete Monthly close" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Delete template" }).click()
  await expect(page.getByText("None yet.", { exact: false })).toBeVisible()
})
