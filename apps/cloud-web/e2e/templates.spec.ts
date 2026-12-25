import { expect, test } from "@playwright/test"
import { expectNoAxeViolations, shot, signUp } from "./helpers"

test("customize a ready made template and order a box with it", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  await signUp(page)
  await page.goto("/templates")
  await expect(page.getByText("None yet.", { exact: false })).toBeVisible()
  await shot(page, "templates.png", true)

  await page.getByRole("button", { name: "Copy for a running box: Finance" }).click()
  await expect(page.getByText("Paste it into the chat with Ace", { exact: false })).toBeVisible()
  const message = await page.evaluate(() => navigator.clipboard.readText())
  expect(message).toContain('Set up this box with the template "Finance"')
  expect(message).toContain("Data, Founder and operations")

  await page.getByRole("button", { name: "New template" }).click()
  await page.getByRole("button", { name: "Save template" }).click()
  await expect(page.getByText("Enter a name.")).toBeVisible()
  await expect(page.getByText("Pick at least one.")).toBeVisible()
  await page.getByRole("button", { name: "Cancel" }).click()

  await page.getByRole("button", { name: "Customize Finance" }).click()
  await page.getByLabel("Name", { exact: true }).fill("Monthly close")
  await expect(page.getByLabel("Name of assistant 1")).toHaveValue("Invoice checker")
  await page.getByRole("button", { name: "Add an assistant" }).click()
  await page.getByLabel("Name of assistant 2").fill("Reminder")
  await page.getByRole("button", { name: "Save template" }).click()
  await expect(page.getByText("Every assistant needs a name and a job.")).toBeVisible()
  await page.getByLabel("What does it do?").nth(1).fill("Reminds me of open invoices.")
  await page.getByRole("button", { name: "Add a routine" }).click()
  await page.getByLabel("Name of routine 1").fill("Cash overview")
  await page.getByRole("button", { name: "Save template" }).click()
  await expect(page.getByText("Every routine needs a name, a task and a time.")).toBeVisible()
  await page.getByLabel("What should Ace do?").fill("Summarize last week.")
  await page.getByLabel("When?").fill("07:30")
  await expectNoAxeViolations(page)
  await shot(page, "template-editor.png", true)
  await page.getByRole("button", { name: "Save template" }).click()
  await expect(page.getByRole("button", { name: "Edit Monthly close" })).toBeVisible()

  await page.getByRole("link", { name: "Use for a new box: Monthly close" }).click()
  await expect(page).toHaveURL(/\/new\?template=/)
  await expect(page.getByRole("radio", { name: /Monthly close/ })).toBeChecked()
  await expect(page.getByText("Cash overview (Every Monday at 07:30)")).toBeVisible()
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

test("another team saves a template from a link", async ({ page, browser, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  await signUp(page)
  await page.goto("/templates")
  await page.getByRole("button", { name: "Customize Finance" }).click()
  await page.getByLabel("Name", { exact: true }).fill("Büro")
  await page.getByRole("button", { name: "Add a routine" }).click()
  await page.getByLabel("Name of routine 1").fill("Cash overview")
  await page.getByLabel("What should Ace do?").fill("List what is overdue.")
  await page.getByRole("button", { name: "Save template" }).click()
  await page.getByRole("button", { name: "Copy a link to Büro" }).click()
  const link = await page.evaluate(() => navigator.clipboard.readText())

  const other = await (await browser.newContext()).newPage()
  await signUp(other)
  await other.goto(link)
  await expect(other.getByText("This template came with a link.", { exact: false })).toBeVisible()
  await expect(other.getByLabel("Name", { exact: true })).toHaveValue("Büro")
  await expect(other.getByLabel("What should Ace do?")).toHaveValue("List what is overdue.")
  await other.getByRole("button", { name: "Save template" }).click()
  await expect(other.getByRole("button", { name: "Edit Büro" })).toBeVisible()
})

test("a box opens the editor with what it does", async ({ page }) => {
  const box = {
    roles: ["data", "unknown"],
    instructions: "Prüfe jede Summe.",
    assistants: [{ name: "Checker", purpose: "Checks sums." }],
    firstTask: "Start",
  }
  const draft = Buffer.from(JSON.stringify(box)).toString("base64url")
  // Signed out first: the draft waits in the tab, never in an address the server sees.
  await page.goto(`/templates#draft=${draft}`)
  await expect(page).toHaveURL(/\/login/)
  expect(page.url()).not.toContain(draft)
  await signUp(page)
  await page.goto("/templates")
  await expect(page.getByLabel("How should Ace work on this box?")).toHaveValue("Prüfe jede Summe.")
  await expect(page.getByRole("button", { name: "Data", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await expect(page).toHaveURL(/\/templates\/?$/)
  await page.getByLabel("Name", { exact: true }).fill("Shared from a box")
  await page.getByRole("button", { name: "Save template" }).click()
  await expect(page.getByRole("button", { name: "Edit Shared from a box" })).toBeVisible()
})
