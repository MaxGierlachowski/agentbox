import { expect, type Page } from "@playwright/test"
import type {
  Backend,
  Billing,
  BillingHistory,
  Box,
  BoxProgress,
  TeamPeople,
} from "@workspace/cloud-contract"
import { expectNoAxeViolations, shot } from "./helpers"

/** The panel API answered by route mocks, for states that need a Stripe event or a failure. */

export const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString()
export const days = (n: number) => at(n * 24 * 60)
export const LONG_NAME = "a-very-long-box-name-for-a-phone"

export const NO_SUB: Box["subscription"] = {
  status: "none",
  trialEndsAt: null,
  currentPeriodEnd: null,
  cancelAtPeriodEnd: false,
  powerOffAt: null,
  deletesAt: null,
  nextChargeCents: null,
}
export const TRIAL = { ...NO_SUB, status: "trialing" as const, trialEndsAt: days(6.5) }
export const ACTIVE = { ...NO_SUB, status: "active" as const, currentPeriodEnd: days(20) }
export const PAST_DUE = { ...ACTIVE, status: "past_due" as const, powerOffAt: days(3) }
export const CANCELED = { ...NO_SUB, status: "canceled" as const, deletesAt: days(25) }

export const box = (over: Partial<Box> = {}): Box => ({
  id: "b1",
  name: "studio",
  host: `${over.name ?? "studio"}.box.example.com`,
  backend: "hetzner",
  location: "fsn1",
  size: "standard",
  state: "ready",
  desiredState: "running",
  version: "0.4.0",
  update: null,
  access: null,
  createdAt: days(-2),
  readyAt: days(-2),
  upSince: days(-2),
  lastSeenAt: at(0),
  silent: false,
  setup: { claimed: true, aiConnected: true, onboardingComplete: true },
  error: null,
  openable: true,
  membersInBox: false,
  backups: true,
  subscription: ACTIVE,
  template: null,
  ...over,
})
export const building = (over: Partial<Box> = {}) =>
  box({ state: "converging", readyAt: null, openable: false, subscription: TRIAL, ...over })
export const requested = (over: Partial<Box> = {}) =>
  building({ state: "requested", version: null, subscription: NO_SUB, ...over })

export const invoice = (id: string, day: number): BillingHistory["invoices"][number] => ({
  id,
  number: `AB-${id}`,
  createdAt: days(day),
  box: "studio",
  totalCents: 2900,
  status: "paid",
  url: "https://invoice.example.com",
})

export const STEPS = ["server", "boot", "install", "claim", "ready"] as const
export const LABELS = [
  "Creating your server",
  "Starting the system",
  "Installing Agentbox",
  "Linking the box to your account",
  "Ready",
]
export const steps = (
  done: number,
  minutesAgo: number,
  current: "running" | "failed" | "pending" = "running",
): BoxProgress["steps"] =>
  STEPS.map((id, i) => ({
    id,
    label: LABELS[i] ?? id,
    status: i < done ? "done" : i === done ? current : "pending",
    at: i < done || (i === done && current === "running") ? at(-minutesAgo) : null,
  }))

export type Scenario = {
  role?: "owner" | "member"
  id: string
  path?: string
  boxes?: Box[]
  billing?: Partial<Billing>
  history?: BillingHistory
  steps?: BoxProgress["steps"]
  installing?: string
  eta?: number
  emails?: boolean
  planForAce?: boolean
  journey?: boolean
  /** Nobody else is in the team. */
  alone?: boolean
  invites?: TeamPeople["invites"]
  backends?: Backend[]
  see: (string | RegExp)[]
  not?: (string | RegExp)[]
}

export async function mockApi(page: Page, s: Scenario) {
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
  const team = { id: "c1", name: "Ada team", role: s.role ?? "owner" }
  const you = { userId: "u1", name: "Ada", email: user.email, role: team.role, you: true }
  const grace = { userId: "u2", name: "Grace", email: "grace@example.com", role: "member" }
  const answers: Record<string, unknown> = {
    "team/people": {
      members: [you, { ...grace, you: false }].slice(0, s.alone ? 1 : 2),
      invites: s.invites ?? [],
    },
    "team/activity": [],
    "account/sessions": [
      { id: "s1", current: true, userAgent: "", createdAt: days(-1), lastSeenAt: at(0) },
    ],
    me: { user, team, teams: [team], invites: [], billing, next: "boxes", boxId: null },
    "templates/list": [],
    "boxes/list": boxes,
    "boxes/backends": s.backends ?? [{ id: "hetzner", locations: ["fsn1", "nbg1", "hel1"] }],
    "boxes/get": first,
    "boxes/progress": {
      box: first,
      steps: s.steps ?? [],
      installing: s.installing ?? null,
      etaSeconds: s.eta ?? null,
    },
    "boxes/checkName": { available: true, reason: null, suggestion: null },
    "billing/get": billing,
    "billing/history": s.history ?? { paidCents: 0, invoices: [], cards: [] },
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
        planForAce: s.planForAce ?? false,
        journey: s.journey ?? false,
      },
    }),
  )
}

export const DEVICES = [
  ["desktop", { width: 1440, height: 900 }],
  ["phone", { width: 360, height: 780 }],
] as const

/** Shows a state and checks its texts, that nothing overflows or throws, and accessibility. */
export async function checkScenario(page: Page, s: Scenario, name: string) {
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
  await shot(page, `${name}.png`, true)
  await expectNoAxeViolations(page)
}
