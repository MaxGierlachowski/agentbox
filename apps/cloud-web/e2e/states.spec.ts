import { expect, test } from "@playwright/test"
import { expectNoAxeViolations, shot } from "./helpers"
import {
  ACTIVE,
  at,
  box,
  building,
  CANCELED,
  checkScenario,
  DEVICES,
  days,
  invoice,
  LONG_NAME,
  mockApi,
  PAST_DUE,
  requested,
  type Scenario,
  steps,
  TRIAL,
} from "./mock-api"

/**
 * Every box and billing state the panel can show, with the API answered by route mocks: most of
 * them need a Stripe event or a provider failure to happen for real.
 */

const BUILD = "/boxes/provisioning?id=b1"
const SCENARIOS: Scenario[] = [
  {
    id: "empty-trial",
    see: ["No box yet", "nothing is charged today"],
    not: ["New box"],
  },
  {
    id: "empty-paid",
    billing: { trialAvailable: false },
    see: ["The first month is charged at checkout"],
    not: ["nothing is charged today"],
  },
  { id: "requested", boxes: [requested()], see: ["Not started", "Start trial"] },
  {
    id: "requested-second",
    boxes: [box(), requested({ id: "b2", name: LONG_NAME })],
    see: ["Not started", "Go to checkout", `Finish the checkout of ${LONG_NAME} first.`],
  },
  {
    id: "silent",
    boxes: [box({ silent: true, lastSeenAt: at(-25) })],
    see: ["Not answering", "has not answered for", "Restart box"],
    not: ["Running"],
  },
  { id: "queued", boxes: [requested({ subscription: TRIAL })], see: ["Queued"] },
  {
    id: "building",
    boxes: [building()],
    steps: steps(2, 4),
    installing: "your browser",
    eta: 230,
    see: ["Building", "View progress", "Installing your browser · About 4 minutes left"],
    not: ["Setup", "Connect your AI"],
  },
  {
    id: "building-error",
    boxes: [building({ error: "Creating your server takes longer than usual. We keep trying." })],
    see: ["We keep trying"],
  },
  {
    id: "failed",
    boxes: [building({ state: "failed", error: "The server did not start." })],
    see: ["Failed", "The server did not start.", "See what happened"],
  },
  {
    id: "ready-trial",
    boxes: [
      box({
        subscription: TRIAL,
        setup: { claimed: true, aiConnected: false, onboardingComplete: false },
      }),
    ],
    see: [
      "Running",
      "Finish setup",
      "Three short steps",
      "Tell Ace what you work on",
      "One box during the trial, up to three after it.",
      "7 days left",
      /€29 on/,
    ],
  },
  {
    id: "ready",
    boxes: [box()],
    see: ["Running", "Open", "Up for", "2 days", "New box", "Box settings", "€29/month"],
    not: ["Another box", "Connect your AI", "during the trial"],
  },
  {
    id: "not-openable",
    boxes: [box({ openable: false })],
    see: ["Running", "Getting the connection ready"],
  },
  {
    id: "canceling",
    boxes: [box({ subscription: { ...ACTIVE, cancelAtPeriodEnd: true } })],
    see: [
      /Paid until .* powered off then\. Its files are deleted 30 days later/,
      "Keep subscription",
    ],
  },
  { id: "stopping", boxes: [box({ desiredState: "stopped" })], see: ["Stopping"] },
  {
    id: "stopped",
    boxes: [box({ state: "stopped", desiredState: "stopped" })],
    see: ["Stopped", "Start box"],
  },
  {
    id: "starting",
    boxes: [box({ state: "booting", openable: false })],
    see: ["Starting"],
    not: ["View progress"],
  },
  {
    id: "past-due",
    boxes: [box({ subscription: PAST_DUE })],
    see: ["Payment failed", /Update your card by .* or this box is powered off/, "Update card"],
  },
  {
    id: "suspended-past-due",
    boxes: [box({ state: "suspended", subscription: { ...PAST_DUE, powerOffAt: days(-1) } })],
    see: ["Powered off", "Update your card to start it again"],
  },
  {
    id: "suspended-canceled",
    boxes: [box({ state: "suspended", subscription: CANCELED })],
    see: ["Powered off", /are deleted on .* unless you reactivate it/, "Reactivate for €29/month"],
  },
  {
    id: "member",
    role: "member",
    boxes: [box({ subscription: PAST_DUE })],
    see: ["Boxes of Ada team.", "Open", "Stop box", "Tell an admin of your team"],
    not: ["Billing", "New box", "Delete box", "Update card"],
  },
  { id: "member-empty", role: "member", see: ["An admin of the team can give you access"] },
  { id: "member-new", role: "member", path: "/new", see: ["Only admins of Ada team"] },
  { id: "deleting", boxes: [box({ desiredState: "deleted" })], see: ["Deleting"] },

  {
    id: "billing-invoices",
    path: "/billing",
    boxes: [box()],
    history: {
      paidCents: 5800,
      invoices: [invoice("in_2", -2), invoice("in_1", -32)],
      cards: [{ boxId: "b1", brand: "visa", last4: "4242", expMonth: 4, expYear: 2029 }],
    },
    see: ["Paid so far", "€58.00", "€29.00", "studio · AB-in_2", "ending in 4242", "Next charge"],
    not: ["No invoices yet"],
  },
  {
    id: "billing-trial",
    path: "/billing",
    boxes: [box({ subscription: TRIAL })],
    see: ["No invoices yet", "€0.00", "Then €29 per month"],
  },
  {
    id: "new-trial",
    path: "/new",
    emails: true,
    see: [
      "Your trial",
      "€0",
      "We email you a reminder",
      /an API key from Anthropic, OpenAI or OpenRouter/,
    ],
    not: ["Lite", "Soon"],
  },
  {
    id: "new-one-backend",
    path: "/new",
    see: ["Germany", "Change"],
    not: ["Hetzner", "Proxmox"],
  },
  {
    id: "new-no-backend",
    path: "/new",
    backends: [],
    see: ["We have no servers to offer yet."],
    not: ["Continue to secure checkout"],
  },
  {
    id: "new-blocked",
    path: "/new",
    boxes: [box({ subscription: TRIAL })],
    see: [
      "You cannot add another box right now. Available after the trial, from",
      "Go to your boxes",
    ],
    not: ["Continue to secure checkout", /Step \d of 3/],
  },
  {
    id: "new-paid",
    path: "/new",
    boxes: [box()],
    see: ["Your subscription", "today, then monthly", "Next monthly charge"],
    not: ["€0", "We email you a reminder", /Step \d of 3/],
  },
  {
    id: "new-refused",
    path: "/new?box=b1",
    boxes: [requested({ name: LONG_NAME, subscription: CANCELED })],
    billing: { trialAvailable: false, trialRefused: true },
    see: ["Your card already had a free trial", "Your box is saved"],
  },

  {
    id: "build-payment",
    path: BUILD,
    boxes: [requested()],
    steps: steps(0, 0, "pending"),
    see: ["Confirming your payment", "Payment"],
    not: ["While you wait"],
  },
  {
    id: "build-running",
    path: BUILD,
    boxes: [building({ name: LONG_NAME })],
    steps: steps(2, 4),
    installing: "your browser",
    emails: true,
    planForAce: true,
    eta: 230,
    see: [
      "Trial started",
      "About 4 minutes left",
      "Usually about 2 minutes",
      "we email you when it is ready",
      "What is happening",
      "Your private computer is reserved",
      "Right now: your browser.",
      "Have your AI access ready",
    ],
    not: ["Build log", "AI key"],
  },
  {
    id: "build-ready",
    path: BUILD,
    boxes: [
      box({
        subscription: TRIAL,
        setup: { claimed: true, aiConnected: false, onboardingComplete: false },
      }),
    ],
    steps: steps(5, 8),
    see: ["Start setup", "Three short steps, then Ace starts working for you."],
    not: ["While you wait"],
  },
  {
    id: "build-slow",
    path: BUILD,
    boxes: [
      building({
        subscription: ACTIVE,
        error: "Starting your box takes longer than usual. We keep trying.",
      }),
    ],
    steps: steps(2, 14),
    see: [
      "Payment confirmed",
      "Taking longer than usual",
      "We keep trying",
      "Have your AI key ready",
    ],
    not: ["we email you"],
  },
  {
    id: "build-failed",
    path: BUILD,
    boxes: [building({ state: "failed", error: "The server did not start." })],
    steps: steps(1, 5, "failed"),
    see: [
      "We could not build",
      "It did not switch on",
      "Nothing was charged.",
      "Build it again",
      "Contact support",
    ],
    not: ["While you wait", "You can close this tab"],
  },

  { id: "billing-none", path: "/billing", see: ["No active subscription"] },
  {
    id: "billing-mixed",
    path: "/billing",
    boxes: [
      box({ subscription: TRIAL }),
      box({ id: "b2", name: "client-one" }),
      box({ id: "b3", name: LONG_NAME, state: "suspended", subscription: CANCELED }),
    ],
    see: [
      /The trial ends on/,
      /Next charge: €29/,
      "Reactivate on the Boxes page",
      "Cancel subscription",
    ],
  },
  {
    id: "billing-canceling",
    path: "/billing",
    boxes: [box({ subscription: { ...ACTIVE, cancelAtPeriodEnd: true } })],
    see: ["Canceled", "Keep subscription"],
    not: ["Cancel subscription"],
  },
  {
    id: "billing-past-due",
    path: "/billing",
    boxes: [box({ subscription: PAST_DUE })],
    see: ["Payment failed", "Update card"],
    not: ["Next charge", "Trial ends"],
  },
]

for (const [device, viewport] of DEVICES)
  test.describe(device, () => {
    test.use({ viewport })
    for (const s of SCENARIOS) test(s.id, ({ page }) => checkScenario(page, s, `${s.id}-${device}`))
  })

test("a box that was ready before is only rebuilt after its name is typed", async ({ page }) => {
  const failed = box({ state: "failed", openable: false, error: "The disk could not be read." })
  await mockApi(page, { id: "rebuild", boxes: [failed], steps: steps(1, 5, "failed"), see: [] })
  await page.goto(BUILD)
  await page.getByRole("button", { name: "Build it again" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("The disk of the old one is lost")
  await shot(page, "rebuild-dialog.png")
  await dialog.getByLabel("Type the box name to confirm").fill("studio")
  const request = page.waitForRequest("**/api/rpc/boxes/retry")
  await dialog.getByRole("button", { name: "Build it again" }).click()
  expect((await request).postDataJSON().json).toEqual({ id: "b1", confirmName: "studio" })
})

test("deleting a paid box says that the subscription ends without a refund", async ({ page }) => {
  await mockApi(page, { id: "delete", boxes: [box()], see: [] })
  await page.goto("/boxes")
  await page.getByRole("button", { name: "Delete box" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("The rest of the month is not refunded.")
  await expect(dialog).toContainText("Want to use the time you paid for?")
  await shot(page, "delete-dialog.png")
  const request = page.waitForRequest("**/api/rpc/billing/portal")
  await dialog.getByRole("button", { name: "Cancel the subscription instead" }).click()
  expect((await request).postDataJSON().json).toEqual({ boxId: "b1", flow: "cancel" })
})

test("an unfinished checkout gets a way back after a while", async ({ page }) => {
  await page.clock.install()
  await mockApi(page, {
    id: "unpaid",
    boxes: [requested()],
    steps: steps(0, 0, "pending"),
    see: [],
  })
  await page.goto(BUILD)
  await expect(page.getByText("Confirming your payment")).toBeVisible()
  await page.clock.runFor(110_000)
  await expect(page.getByRole("link", { name: "Go to checkout" })).toHaveCount(0)
  await page.clock.runFor(15_000)
  await expect(page.getByRole("link", { name: "Go to checkout" })).toBeVisible()
  await shot(page, "build-payment-late.png")
})

test("after the checkout, a late payment never asks to pay again", async ({ page }) => {
  await page.clock.install()
  await mockApi(page, {
    id: "late",
    boxes: [requested()],
    steps: steps(0, 0, "pending"),
    see: [],
  })
  await page.goto(`${BUILD}&session_id=cs_test_1`)
  await expect(page.getByText("Confirming your payment")).toBeVisible()
  await page.clock.runFor(125_000)
  await expect(page.getByText("You do not need to pay again")).toBeVisible()
  await expect(page.getByRole("link", { name: "Go to checkout" })).toHaveCount(0)
})

test("billing opens the right task at Stripe", async ({ page }) => {
  for (const [subscription, button, flow] of [
    [ACTIVE, "Cancel subscription of studio", "cancel"],
    [PAST_DUE, "Update card", "payment_method"],
  ] as const) {
    await mockApi(page, { id: "portal", boxes: [box({ subscription })], see: [] })
    await page.goto("/billing")
    const request = page.waitForRequest("**/api/rpc/billing/portal")
    await page.getByRole("main").getByRole("button", { name: button }).click()
    expect((await request).postDataJSON().json).toEqual({ boxId: "b1", flow })
    await page.unrouteAll()
  }
})

test("a canceled subscription can be kept", async ({ page }) => {
  const canceled = box({ subscription: { ...ACTIVE, cancelAtPeriodEnd: true } })
  for (const [path, button] of [
    ["/billing", "Keep subscription of studio"],
    ["/boxes", "Keep subscription"],
  ] as const) {
    await mockApi(page, { id: "keep", boxes: [canceled], see: [] })
    await page.route("**/api/rpc/billing/keep", async (r) => {
      expect(r.request().postDataJSON().json).toEqual({ boxId: "b1" })
      await mockApi(page, { id: "kept", boxes: [box()], see: [] })
      await r.fulfill({ json: { json: box(), meta: [] } })
    })
    await page.goto(path)
    await page.getByRole("button", { name: button }).click()
    await expect(page.getByText("The subscription of studio continues.")).toBeVisible()
    await expect(page.getByRole("button", { name: button })).toHaveCount(0)
    await page.unrouteAll()
  }
})

test("the tab and a notification say when the box is ready", async ({ page }) => {
  await page.addInitScript(() => {
    const shown: string[] = []
    class FakeNotification {
      static permission = "granted"
      static requestPermission = async () => "granted"
      constructor(title: string) {
        shown.push(title)
      }
    }
    Object.assign(window, { Notification: FakeNotification, shown })
  })
  await mockApi(page, { id: "wait", boxes: [building()], steps: steps(2, 4), eta: 230, see: [] })
  await page.goto(BUILD)
  await expect(page).toHaveTitle("4 min left · studio")
  await page.getByRole("button", { name: "Notify me when it is ready" }).click()
  // The wish survives a reload.
  await page.reload()
  await expect(page.getByText("We notify you here when it is ready.")).toBeVisible()
  await mockApi(page, { id: "done", boxes: [box()], steps: steps(5, 8), see: [] })
  await expect(page).toHaveTitle("Ready · studio")
  expect(await page.evaluate(() => (window as unknown as { shown: string[] }).shown)).toEqual([
    "studio is ready",
  ])
  const request = page.waitForRequest("**/api/rpc/boxes/openUrl**")
  await page.getByRole("button", { name: "Open" }).click()
  await request
})

test("a box with a newer release opens where the update starts", async ({ page }) => {
  await mockApi(page, {
    id: "update",
    boxes: [box({ update: "0.5.0", version: "0.4.0" })],
    see: [],
  })
  await page.goto("/boxes")
  const request = page.waitForRequest("**/api/rpc/boxes/openUrl**")
  await shot(page, "box-update.png")
  await page.getByRole("button", { name: "Update to 0.5.0" }).click()
  expect((await request).postData()).toContain('"page":"update"')
})

test("an error of the checkout stays on the page after the box was saved", async ({ page }) => {
  await mockApi(page, { id: "full", see: [] })
  await page.route("**/api/rpc/boxes/create", (r) =>
    r.fulfill({ json: { json: requested(), meta: [] } }),
  )
  await page.route("**/api/rpc/boxes/get**", (r) =>
    r.fulfill({ json: { json: requested(), meta: [] } }),
  )
  const message = "We have no free servers right now. Nothing was charged."
  await page.route("**/api/rpc/billing/checkout", (r) =>
    r.fulfill({
      status: 412,
      json: {
        json: { defined: false, code: "PRECONDITION_FAILED", status: 412, message },
        meta: [],
      },
    }),
  )
  await page.goto("/new")
  await expect(page.getByText("Available", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Continue to secure checkout" }).click()
  await expect(page).toHaveURL(/box=b1/)
  await expect(page.getByRole("alert").filter({ hasText: message })).toBeVisible()
})

test("a voucher shows its price before the checkout and goes along", async ({ page }) => {
  await mockApi(page, { id: "voucher", see: [] })
  const free = { code: "FRIEND", duration: "forever", months: null, todayCents: 0 }
  const message = "This voucher code is not valid or was used up."
  await page.route("**/api/rpc/billing/voucher**", (r) =>
    r.request().postData()?.includes("FRIEND")
      ? r.fulfill({ json: { json: free, meta: [] } })
      : r.fulfill({
          status: 400,
          json: { json: { defined: false, code: "BAD_REQUEST", status: 400, message }, meta: [] },
        }),
  )
  await page.route("**/api/rpc/boxes/create", (r) =>
    r.fulfill({ json: { json: requested(), meta: [] } }),
  )
  await page.route("**/api/rpc/boxes/get**", (r) =>
    r.fulfill({ json: { json: requested(), meta: [] } }),
  )
  await page.route("**/api/rpc/billing/checkout", (r) =>
    r.fulfill({ json: { json: { url: "/checkout-of-stripe" }, meta: [] } }),
  )
  await page.goto("/new")
  await page.getByRole("button", { name: "I have a voucher code" }).click()
  const field = page.getByLabel("Voucher code")
  await field.fill("NOPE")
  await field.press("Enter")
  await expect(page.getByText(message)).toBeVisible()
  await field.fill("FRIEND")
  await expect(page.getByText(message)).toHaveCount(0)
  await page.getByRole("button", { name: "Apply" }).click()
  await expect(page.getByText("Your box is free, for good. You do not need a card.")).toBeVisible()
  await expect(page.getByText("Your trial", { exact: true })).toHaveCount(0)
  await expectNoAxeViolations(page)
  await shot(page, "voucher.png")
  const order = page.waitForRequest("**/api/rpc/billing/checkout")
  await page.getByRole("button", { name: "Continue to secure checkout" }).click()
  expect((await order).postDataJSON().json).toEqual({ boxId: "b1", voucher: "FRIEND" })
})

test("the order goes on while the name is still being checked", async ({ page }) => {
  await mockApi(page, { id: "checking", see: [] })
  await page.route("**/api/rpc/boxes/checkName**", () => {}) // never answers
  const message = "This name is taken."
  await page.route("**/api/rpc/boxes/create", (r) =>
    r.fulfill({
      status: 409,
      json: { json: { defined: false, code: "CONFLICT", status: 409, message }, meta: [] },
    }),
  )
  await page.goto("/new")
  await expect(page.getByText("Checking", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Continue to secure checkout" }).click()
  await expect(page.getByRole("alert").filter({ hasText: message })).toBeVisible()
  // The error belongs to the old name.
  await page.getByLabel("Name", { exact: true }).fill("another-name")
  await expect(page.getByText(message)).toHaveCount(0)
})

test("with access to another backend it can be chosen in tabs", async ({ page }) => {
  await mockApi(page, {
    id: "backends",
    see: [],
    backends: [
      { id: "hetzner", locations: ["fsn1", "nbg1", "hel1"] },
      { id: "proxmox", locations: ["private"] },
    ],
  })
  const orders: unknown[] = []
  await page.route("**/api/rpc/boxes/create", (r) => {
    orders.push(r.request().postDataJSON().json)
    return r.fulfill({ status: 409, json: { json: { code: "CONFLICT", status: 409 } } })
  })
  await page.goto("/new")
  await expect(page.getByRole("tab", { name: "Hetzner" })).toHaveAttribute("aria-selected", "true")
  await page.getByRole("button", { name: "Change location" }).click()
  await page.getByText("Finland", { exact: true }).click()
  await shot(page, "new-backends-hetzner.png", true)

  await page.getByRole("tab", { name: "Proxmox" }).click()
  await expect(page.getByRole("tabpanel")).toContainText("Private server")
  await expect(page.getByRole("button", { name: "Change location" })).toHaveCount(0)
  await expectNoAxeViolations(page)
  await shot(page, "new-backends-proxmox.png", true)
  await page.setViewportSize({ width: 390, height: 844 })
  await shot(page, "new-backends-phone.png", true)

  await page.getByRole("button", { name: "Continue to secure checkout" }).click()
  await expect.poll(() => orders).toHaveLength(1)
  expect(orders[0]).toMatchObject({ backend: "proxmox", location: "private" })
})

test("on a phone the order button is on the first screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockApi(page, { id: "phone", journey: true, emails: true, see: [] })
  await page.goto("/new")
  // The tallest state: before the settings arrive, this line and its height are missing.
  await expect(page.getByText("We email you a reminder")).toBeVisible()
  await expect(page.getByRole("button", { name: "Continue to secure checkout" })).toBeInViewport({
    ratio: 1,
  })
})
