import { expect, type Page, test } from "@playwright/test"
import type { Billing, Box, BoxProgress } from "@workspace/cloud-contract"
import { expectNoAxeViolations, shot } from "./helpers"

/**
 * Every box and billing state the panel can show, with the API answered by route mocks: most of
 * them need a Stripe event or a provider failure to happen for real.
 */

const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString()
const days = (n: number) => at(n * 24 * 60)
const LONG_NAME = "a-very-long-box-name-for-a-phone"

const NO_SUB: Box["subscription"] = {
  status: "none",
  trialEndsAt: null,
  currentPeriodEnd: null,
  cancelAtPeriodEnd: false,
  powerOffAt: null,
  deletesAt: null,
}
const TRIAL = { ...NO_SUB, status: "trialing" as const, trialEndsAt: days(6.5) }
const ACTIVE = { ...NO_SUB, status: "active" as const, currentPeriodEnd: days(20) }
const PAST_DUE = { ...ACTIVE, status: "past_due" as const, powerOffAt: days(3) }
const CANCELED = { ...NO_SUB, status: "canceled" as const, deletesAt: days(25) }

const box = (over: Partial<Box> = {}): Box => ({
  id: "b1",
  name: "studio",
  host: `${over.name ?? "studio"}.box.example.com`,
  location: "fsn1",
  size: "standard",
  state: "ready",
  desiredState: "running",
  version: "0.4.0",
  createdAt: days(-2),
  readyAt: days(-2),
  upSince: days(-2),
  lastSeenAt: at(0),
  setup: { claimed: true, aiConnected: true, onboardingComplete: true },
  error: null,
  openable: true,
  subscription: ACTIVE,
  ...over,
})
const building = (over: Partial<Box> = {}) =>
  box({ state: "converging", readyAt: null, openable: false, subscription: TRIAL, ...over })
const requested = (over: Partial<Box> = {}) =>
  building({ state: "requested", version: null, subscription: NO_SUB, ...over })

const STEPS = ["server", "boot", "install", "claim", "ready"] as const
const LABELS = [
  "Creating your server",
  "Starting the system",
  "Installing Hermes, Paseo and Chrome",
  "Linking the box to your account",
  "Ready",
]
const steps = (
  done: number,
  minutesAgo: number,
  current: "running" | "failed" | "pending" = "running",
): BoxProgress["steps"] =>
  STEPS.map((id, i) => ({
    id,
    label: LABELS[i] ?? id,
    status: i < done ? "done" : i === done ? current : "pending",
    at: i < done ? at(-minutesAgo) : null,
  }))

type Scenario = {
  id: string
  path?: string
  boxes?: Box[]
  billing?: Partial<Billing>
  steps?: BoxProgress["steps"]
  emails?: boolean
  see: (string | RegExp)[]
  not?: (string | RegExp)[]
}

async function mockApi(page: Page, s: Scenario) {
  const boxes = s.boxes ?? []
  const first = boxes[0]
  const billing: Billing = {
    ...(first?.subscription ?? NO_SUB),
    configured: true,
    trialAvailable: !first || first.subscription.status === "none",
    trialRefused: false,
    ...s.billing,
  }
  const user = {
    id: "u1",
    email: "ada@example.com",
    name: "Ada",
    emailVerified: true,
    createdAt: days(-9),
  }
  const answers: Record<string, unknown> = {
    me: { user, billing, next: "boxes", boxId: null },
    "boxes/list": boxes,
    "boxes/get": first,
    "boxes/progress": { box: first, steps: s.steps ?? [], installing: null, etaSeconds: null },
    "boxes/checkName": { available: true, reason: null, suggestion: null },
    "billing/get": billing,
  }
  await page.route("**/api/rpc/**", (r) => {
    const key = new URL(r.request().url()).pathname.replace("/api/rpc/", "")
    if (!(key in answers)) return r.fulfill({ status: 404, json: { json: {} } })
    return r.fulfill({ json: { json: answers[key], meta: [] } })
  })
  await page.route("**/api/config", (r) =>
    r.fulfill({
      json: {
        authConfigured: true,
        accountUrl: null,
        billingConfigured: true,
        environment: "development",
        boxDomain: "box.example.com",
        emailConfigured: s.emails ?? false,
      },
    }),
  )
}

const BUILD = "/boxes/provisioning?id=b1"
const SCENARIOS: Scenario[] = [
  {
    id: "empty-trial",
    see: ["No box yet", "nothing is charged today"],
    not: ["Another box"],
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
  { id: "queued", boxes: [requested({ subscription: TRIAL })], see: ["Queued"] },
  { id: "building", boxes: [building()], see: ["Building", "View progress"] },
  {
    id: "building-error",
    boxes: [building({ error: "Creating your server takes longer than usual. We keep trying." })],
    see: ["We keep trying"],
  },
  {
    id: "failed",
    boxes: [building({ state: "failed", error: "The server did not start." })],
    see: ["Failed", "See what happened"],
  },
  {
    id: "ready-trial",
    boxes: [
      box({
        subscription: TRIAL,
        setup: { claimed: true, aiConnected: false, onboardingComplete: false },
      }),
    ],
    see: ["Running", "Finish setup", "7 days left", /€29 on/],
  },
  { id: "ready", boxes: [box()], see: ["Running", "Open"] },
  {
    id: "not-openable",
    boxes: [box({ openable: false })],
    see: ["Running", "Getting the connection ready"],
  },
  {
    id: "canceling",
    boxes: [box({ subscription: { ...ACTIVE, cancelAtPeriodEnd: true } })],
    see: [/Paid until .* powered off then/, "Manage billing"],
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
  { id: "deleting", boxes: [box({ desiredState: "deleted" })], see: ["Deleting"] },

  {
    id: "new-trial",
    path: "/new",
    emails: true,
    see: ["Your trial", "€0", "We email you a reminder"],
  },
  {
    id: "new-paid",
    path: "/new",
    boxes: [box()],
    see: ["Your subscription", "today, then monthly", "Next monthly charge"],
    not: ["€0", "We email you a reminder"],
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
    emails: true,
    see: ["Trial started", "Usually 8 to 10 minutes", "we email you when it is ready"],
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
    see: ["Payment confirmed", "Taking longer than usual", "We keep trying"],
    not: ["we email you"],
  },
  {
    id: "build-failed",
    path: BUILD,
    boxes: [building({ state: "failed", error: "The server did not start." })],
    steps: steps(1, 5, "failed"),
    see: ["We could not build", "Build it again", "Contact support"],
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
    see: [/The trial ends on/, /Next charge: €29/, "Reactivate on the Boxes page"],
  },
  {
    id: "billing-past-due",
    path: "/billing",
    boxes: [box({ subscription: PAST_DUE })],
    see: ["Payment failed", "Update card"],
    not: ["Next charge", "Trial ends"],
  },
]

for (const [device, viewport] of [
  ["desktop", { width: 1440, height: 900 }],
  ["phone", { width: 360, height: 780 }],
] as const) {
  test.describe(device, () => {
    test.use({ viewport })
    for (const s of SCENARIOS)
      test(s.id, async ({ page }) => {
        const errors: string[] = []
        page.on("pageerror", (e) => errors.push(e.message))
        await mockApi(page, s)
        await page.goto(s.path ?? "/boxes")
        for (const text of s.see)
          await expect(page.getByText(text).filter({ visible: true }).first()).toBeVisible()
        for (const text of s.not ?? [])
          await expect(page.getByText(text).filter({ visible: true })).toHaveCount(0)
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        )
        expect(overflow).toBeLessThanOrEqual(0)
        expect(errors).toEqual([])
        await shot(page, `${s.id}-${device}.png`, true)
        await expectNoAxeViolations(page)
      })
  })
}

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
  await expect(page.getByRole("dialog")).toContainText("The rest of the month is not refunded.")
  await shot(page, "delete-dialog.png")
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
  await page.clock.runFor(35_000)
  await expect(page.getByRole("link", { name: "Go to checkout" })).toBeVisible()
  await shot(page, "build-payment-late.png")
})
