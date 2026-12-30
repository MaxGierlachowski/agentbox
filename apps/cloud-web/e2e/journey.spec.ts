import { expect, type Page, test } from "@playwright/test"
import {
  completeMockLogto,
  expectNoAxeViolations,
  freshContext,
  saveBox,
  shot,
  signUp,
  startTrial,
  uniqueName,
} from "./helpers"
import {
  ACTIVE,
  box,
  building,
  checkScenario,
  DEVICES,
  days,
  invoice,
  mockApi,
  PAST_DUE,
  type Scenario,
  steps,
  TRIAL,
} from "./mock-api"

/** The panel of the new journey (`JOURNEY=1`): boxes, access, billing, account and the ways into the box. */

const HINT = "Looking for the settings of Ace?"
const OLD_TABS = [/^Team$/]
const NEW_SETUP = { claimed: true, aiConnected: false, onboardingComplete: false }
const second = box({
  id: "b2",
  name: "client-one",
  createdAt: days(-40),
  access: ["u2"],
  subscription: { ...ACTIVE, currentPeriodEnd: days(5) },
})

const SCENARIOS: Scenario[] = [
  { id: "empty", see: ["No box yet", "nothing is charged today", "Templates"], not: [HINT] },
  {
    id: "boxes",
    boxes: [box(), second],
    see: ["Every box is its own private server", "Open studio", HINT, "Code and projects"],
    not: OLD_TABS,
  },
  {
    id: "setup",
    boxes: [box({ subscription: TRIAL, setup: NEW_SETUP })],
    see: [
      "Ready for setup",
      "Finish setup",
      "7 days left",
      "Available after the trial",
      "Finish the setup of studio to open them.",
    ],
    not: ["Three short steps"],
  },
  {
    id: "building",
    boxes: [building()],
    steps: steps(2, 1),
    installing: "your browser",
    eta: 70,
    see: [
      "Setting up your assistant and tools · About 2 minutes left",
      "You can open them once studio is ready.",
    ],
    not: ["Open the box settings", "Installing"],
  },
  {
    id: "stopped",
    boxes: [box({ state: "stopped", desiredState: "stopped", openable: false })],
    see: ["Start box", "Start studio to open them."],
    not: ["Open studio"],
  },
  { id: "past-due", boxes: [box({ subscription: PAST_DUE })], see: ["Payment failed"] },
  {
    id: "access",
    path: "/access",
    boxes: [box(), second],
    see: [
      "Invite somebody",
      "Access to boxes",
      "Everybody in the team",
      "Admins and 1 chosen member",
      "Phone and devices",
      "Team name",
      "Activity",
    ],
    not: ["People and their rights"],
  },
  {
    id: "access-rights",
    path: "/access",
    boxes: [box({ membersInBox: true })],
    see: ["What each person may do, you set in the box.", "People and their rights"],
    not: ["Whoever uses a box sees"],
  },
  {
    id: "access-member",
    role: "member",
    path: "/access",
    boxes: [box()],
    see: ["People", "The boxes you can use."],
    not: ["Invite somebody", "Team name", /^Change$/, /^Billing$/],
  },
  {
    id: "billing",
    path: "/billing",
    boxes: [box(), second],
    history: {
      paidCents: 5800,
      invoices: [invoice("in_2", -2), invoice("in_1", -32)],
      cards: [{ boxId: "b1", brand: "visa", last4: "4242", expMonth: 4, expYear: 2029 }],
    },
    see: [
      "€58.00",
      "2 invoices",
      "Next payment",
      "Oldest since",
      "Running for 2 days.",
      "Add another box",
      "Manage at Stripe",
      "Usage of Ace",
    ],
  },
  { id: "billing-none", path: "/billing", see: ["Nothing planned", "None yet"], not: [HINT] },
  {
    id: "billing-member",
    role: "member",
    path: "/billing",
    boxes: [box()],
    see: ["The admins of Ada team take care of billing."],
  },
  {
    id: "account",
    path: "/account",
    boxes: [box()],
    see: ["Sign in", "Now", "This browser", "we never see them", "Delete account"],
  },
  { id: "templates", path: "/templates", boxes: [box()], see: ["Your templates", "Ready made"] },
]

for (const [device, viewport] of DEVICES)
  test.describe(device, () => {
    test.use({ viewport })
    for (const s of SCENARIOS)
      test(s.id, async ({ page }) => {
        await checkScenario(page, { ...s, journey: true }, `journey-${s.id}-${device}`)
      })
  })

test("website, support and sign out stay in reach on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockApi(page, { id: "phone", journey: true, boxes: [box()], see: [] })
  await page.goto("/boxes")
  for (const name of ["Website", "Support"])
    await expect(page.getByRole("link", { name }).filter({ visible: true })).toHaveCount(1)
  await expect(
    page.getByRole("button", { name: "Sign out" }).filter({ visible: true }),
  ).toHaveCount(1)
})

test("links into the box ask for a page of the chosen box", async ({ page }) => {
  await mockApi(page, { id: "links", journey: true, boxes: [box(), second], see: [] })
  const asked = async (click: () => Promise<void>) => {
    const request = page.waitForRequest("**/api/rpc/boxes/openUrl**")
    await click()
    return decodeURIComponent((await request).url() + ((await request).postData() ?? ""))
  }
  await page.goto("/boxes")
  const hint = page.getByRole("complementary", { name: "Settings in the box" })
  const first = await asked(() => hint.getByRole("button", { name: "AI account" }).click())
  expect(first).toContain('"page":"settings:ai"')
  expect(first).toContain('"id":"b1"')
  await expect(hint.getByRole("button", { name: "AI account" })).toBeEnabled()
  await hint.getByLabel("Box").selectOption("client-one")
  const other = await asked(() =>
    hint.getByRole("button", { name: "Open the box settings" }).click(),
  )
  expect(other).toContain('"page":"settings:overview"')
  expect(other).toContain('"id":"b2"')
})

test("who gets in is set here, what they may do in the box", async ({ page }) => {
  await mockApi(page, {
    id: "rights",
    journey: true,
    boxes: [box({ membersInBox: true }), second],
    see: [],
  })
  await page.goto("/access")
  const dialog = page.getByRole("dialog")
  await page.getByRole("button", { name: "Change access to client-one" }).click()
  await expect(dialog.getByText("Whoever uses a box sees")).toBeVisible()
  await expect(dialog.getByRole("button", { name: "Set rights in the box" })).toHaveCount(0)
  await dialog.getByRole("button", { name: "Cancel" }).click()

  await page.getByRole("button", { name: "Change access to studio" }).click()
  await shot(page, "journey-access-rights-dialog.png")
  const request = page.waitForRequest("**/api/rpc/boxes/openUrl**")
  await dialog.getByRole("button", { name: "Set rights in the box" }).click()
  const { url, postData } = { url: (await request).url(), postData: (await request).postData() }
  expect(decodeURIComponent(url + (postData ?? ""))).toContain('"page":"settings:members"')
})

const journeyOn = (page: Page) =>
  page.context().route("**/api/config", async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), journey: true } })
  })

test("access: invite, limit a box, change the role and remove, against the real server", async ({
  page,
  browser,
}) => {
  await journeyOn(page)
  await signUp(page)
  const { name } = await saveBox(page)
  // Old addresses, for example in invitations, lead to the new page.
  await page.goto("/team")
  await expect(page).toHaveURL(/\/access$/)
  const colleague = `${uniqueName("grace")}@example.com`
  await page.getByLabel("Email address").fill(colleague)
  await page.getByRole("button", { name: "Send invitation" }).click()
  await expect(page.getByText(/Invited as member/)).toBeVisible()

  const context = await browser.newContext()
  const guest = await context.newPage()
  await freshContext(context)
  await journeyOn(guest)
  await guest.goto("/signup")
  await completeMockLogto(guest, colleague, "Grace Hopper")
  await expect(guest).toHaveURL(/\/access$/)
  await guest.getByRole("button", { name: "Join team Ada Lovelace team" }).click()
  // A new box is only for the admins until they share it.
  await expect(guest.getByText(/has no box for you yet/)).toBeVisible()

  await page.reload()
  await expect(page.getByText("Only you and admins", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: `Change access to ${name}` }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByLabel("Only me and admins")).toBeChecked()
  await dialog.getByLabel("Certain people").check()
  await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled()
  await dialog.getByLabel("Grace Hopper").check()
  await shot(page, "journey-access-dialog.png")
  await dialog.getByRole("button", { name: "Save" }).click()
  await expect(page.getByText("Admins and 1 chosen member")).toBeVisible()
  await guest.reload()
  await expect(guest.getByRole("heading", { name })).toBeVisible()

  await page.getByLabel(`Role of ${colleague}`).selectOption("admin")
  await expect(page.getByText("made Grace Hopper an admin")).toBeVisible()
  await page.getByRole("button", { name: `Remove ${colleague}` }).click()
  await dialog.getByRole("button", { name: "Remove" }).click()
  await expect(page.getByLabel(`Role of ${colleague}`)).toHaveCount(0)
  await context.close()
})

test("a box: restore a backup, restart, stop and delete, against the real server", async ({
  page,
}) => {
  test.setTimeout(240_000)
  await journeyOn(page)
  await signUp(page)
  const { name, boxId } = await saveBox(page)
  startTrial(boxId)
  await page.goto("/boxes")
  const card = page.getByRole("article", { name })
  const ready = card.getByText("Ready for setup", { exact: true })
  const dialog = page.getByRole("dialog")
  await expect(ready).toBeVisible({ timeout: 120_000 })

  await card.getByRole("button", { name: "Backups" }).click()
  await dialog.getByRole("radio").first().check()
  await dialog.getByLabel("Type the box name to confirm").fill(name)
  await dialog.getByRole("button", { name: "Restore", exact: true }).click()
  await expect(page.getByText(`${name} is being restored.`)).toBeVisible()
  await expect(ready).toBeVisible({ timeout: 60_000 })

  await card.getByRole("button", { name: "Restart box" }).click()
  await dialog.getByRole("button", { name: "Restart box" }).click()
  await expect(card.getByText("Your box is restarting.")).toBeVisible()
  await expect(card.getByText("Your box is restarting.")).toBeHidden({ timeout: 60_000 })
  await expect(ready).toBeVisible({ timeout: 60_000 })

  await card.getByRole("button", { name: "Stop box" }).click()
  await dialog.getByRole("button", { name: "Stop box" }).click()
  await card.getByRole("button", { name: "Start box" }).click({ timeout: 60_000 })
  await expect(ready).toBeVisible({ timeout: 60_000 })

  await card.getByRole("button", { name: "Delete box" }).click()
  await dialog.getByLabel("Type the box name to confirm").fill(name)
  await dialog.getByRole("button", { name: "Delete box" }).click()
  await expect(page.getByRole("heading", { name: "No box yet" })).toBeVisible()
})

for (const journey of [true, false])
  test(`waiting shows ${journey ? "Ace's sphere" : "the orb of the old panel"}`, async ({
    page,
  }) => {
    await mockApi(page, { id: "waiting", journey, boxes: [box()], see: [] })
    await page.route("**/api/rpc/boxes/list**", () => {})
    await page.goto("/boxes")
    await expect(page.getByText("Loading your boxes…")).toBeVisible()
    const main = page.getByRole("main")
    await expect(main.locator("[data-slot=ace-sphere]")).toHaveCount(journey ? 1 : 0)
    await expect(main.locator(".stage-orb")).toHaveCount(journey ? 0 : 1)
    if (journey) await shot(page, "journey-waiting.png")
  })

test("a box whose setup is open leads to the introduction", async ({ page }) => {
  const fresh = box({ subscription: TRIAL, setup: NEW_SETUP })
  await mockApi(page, { id: "finish", journey: true, boxes: [fresh], see: [] })
  await page.goto("/boxes")
  await expect(page.getByRole("link", { name: "Finish setup" })).toHaveAttribute(
    "href",
    /^\/meet\/?\?id=b1$/,
  )
  await page.getByRole("button", { name: "Open studio" }).click()
  await expect(page).toHaveURL(/\/meet\/?\?id=b1$/)
})

test("the access dialog shows who is invited but has not joined", async ({ page }) => {
  const invites = [
    { id: "i1", email: "sam@example.com", role: "admin", expiresAt: days(14) },
  ] as const
  await mockApi(page, {
    id: "invited",
    journey: true,
    boxes: [box()],
    alone: true,
    invites: [...invites],
    see: [],
  })
  await page.goto("/boxes")
  await page.getByRole("button", { name: "Access" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByText("sam@example.com · Admin")).toBeVisible()
  await expect(dialog.getByLabel("Whole team")).toBeChecked()
  await expect(dialog.getByLabel("Certain people")).toBeDisabled()
  await expect(dialog.getByText("once they joined your team")).toBeVisible()
  await shot(page, "journey-access-invited.png")
  await expectNoAxeViolations(page)
})

test("coming back from the box, its button is usable again", async ({ page }) => {
  await mockApi(page, { id: "back", journey: true, boxes: [box()], see: [] })
  await page.route("**/api/rpc/boxes/openUrl**", (r) =>
    r.fulfill({ json: { json: { url: "#box" }, meta: [] } }),
  )
  await page.goto("/boxes")
  const open = page.getByRole("button", { name: "Open", exact: true })
  await open.click()
  await expect(open).toBeDisabled()
  // What the browser sends when it brings the page back as it was.
  await page.evaluate(() =>
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })),
  )
  await expect(open).toBeEnabled()
})
