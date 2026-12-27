import { expect, type Page, test } from "@playwright/test"
import { expectNoAxeViolations, shot } from "./helpers"
import {
  at,
  box,
  building,
  checkScenario,
  DEVICES,
  mockApi,
  requested,
  type Scenario,
  steps,
  TRIAL,
} from "./mock-api"

/** From the build to the chat (`JOURNEY=1`): the build page, the introduction to Ace, and the wait. */

const BUILD = "/boxes/provisioning?id=b1"
const MEET = "/meet?id=b1"
const NEW_SETUP = { claimed: true, aiConnected: false, onboardingComplete: false }
const fresh = box({ subscription: TRIAL, setup: NEW_SETUP })

const BUILDING: Omit<Scenario, "id" | "see"> = {
  boxes: [building({ setup: NEW_SETUP })],
  steps: steps(2, 1),
  eta: 70,
}
const READY = { boxes: [fresh], steps: steps(5, 2) }

const mock = (page: Page, s: Omit<Scenario, "id" | "see">) =>
  mockApi(page, { id: "meet", journey: true, planForAce: true, ...s, see: [] })
const seen = (page: Page, step = 5) =>
  page.addInitScript((n) => localStorage.setItem("ab_intro_b1", String(n)), step)
const bar = (page: Page) => page.getByRole("progressbar")
const share = async (page: Page) => Number(await bar(page).getAttribute("aria-valuenow"))
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true })

/** Stands in for the box behind the link. Call it after `mock`, whose routes would win otherwise. */
async function fakeBox(page: Page) {
  await page.route("**/api/rpc/boxes/openUrl**", (r) =>
    r.fulfill({ json: { json: { url: "/the-box" }, meta: [] } }),
  )
  await page.route("**/the-box", (r) =>
    r.fulfill({ contentType: "text/html", body: "<h1>Chat with Ace</h1>" }),
  )
}

/** Fills with the links into the box that the page asks for. */
function askedLinks(page: Page) {
  const asked: string[] = []
  page.on("request", (r) => {
    if (r.url().includes("/boxes/openUrl"))
      asked.push(decodeURIComponent(r.url() + (r.postData() ?? "")))
  })
  return asked
}

const SCENARIOS: (Scenario & { intro?: number })[] = [
  {
    id: "build",
    path: BUILD,
    ...BUILDING,
    planForAce: true,
    see: [
      "Meet Ace while we build",
      "The build goes on behind it.",
      "Setting up your assistant and tools",
      "Have your AI access ready",
    ],
    not: ["Look around the live demo"],
  },
  {
    id: "build-ready",
    path: BUILD,
    ...READY,
    see: ["Meet Ace", "Your box is up. Ace is waiting for you."],
    not: ["Start setup", "Three short steps"],
  },
  { id: "build-seen", path: BUILD, intro: 5, ...BUILDING, see: ["Go to Ace"], not: ["Meet Ace"] },
  {
    id: "build-payment",
    path: BUILD,
    boxes: [requested()],
    steps: steps(0, 0, "pending"),
    see: ["Confirming your payment"],
    not: ["Meet Ace"],
  },
  {
    id: "waiting",
    path: MEET,
    intro: 5,
    ...BUILDING,
    see: [
      "Ace is moving in",
      "the conversation starts by itself",
      "About 2 minutes left",
      "It is switched on",
      "Setting up Ace, your coding agents and your browser",
    ],
    not: ["Contact support"],
  },
  {
    id: "waiting-slow",
    path: MEET,
    intro: 5,
    boxes: BUILDING.boxes,
    steps: steps(2, 14),
    emails: true,
    see: [
      "This takes longer than usual. We keep going and email you when it is ready.",
      "Contact support",
      "Go to your boxes",
      "Still working on it",
    ],
  },
  {
    id: "waiting-trouble",
    path: MEET,
    intro: 5,
    ...BUILDING,
    boxes: [building({ setup: NEW_SETUP, error: "We keep trying." })],
    see: ["This takes longer than usual. We keep going.", "Contact support"],
  },
  {
    id: "order",
    path: "/new",
    planForAce: true,
    see: ["You also need your own AI access"],
    not: [/from Anthropic/],
  },
]

for (const [device, viewport] of DEVICES)
  test.describe(device, () => {
    test.use({ viewport })
    for (const { intro, ...s } of SCENARIOS)
      test(s.id, async ({ page }) => {
        if (intro) await seen(page, intro)
        await checkScenario(page, { ...s, journey: true }, `meet-${s.id}-${device}`)
      })

    test("introduction, wait and chat in one go", async ({ page }) => {
      const asked = askedLinks(page)
      await mock(page, BUILDING)
      await page.goto(BUILD)
      await page.getByRole("link", { name: "Meet Ace while we build" }).click()
      await expect(page).toHaveURL(/\/meet\?id=b1$/)
      await expect(page.getByText("Setting up your Agentbox")).toBeVisible()
      await expect.poll(() => share(page)).toBeGreaterThan(30)
      for (const name of ["Let's go", "Continue", "Turn on Ace", "Continue", "Continue"]) {
        await expect(button(page, name)).toBeVisible()
        await shot(page, `meet-intro-${device}.png`)
        if (name === "Turn on Ace") {
          await expect(page.getByRole("radiogroup")).toHaveCSS("opacity", "1")
          await page.getByRole("radio", { name: "Full", exact: true }).click()
          await expect(page.getByRole("radio", { checked: true })).toHaveText("Full")
          // The pill glides for 0.9 s; colours count once it rests.
          await page.waitForTimeout(1_000)
          await expectNoAxeViolations(page)
        }
        await button(page, name).click()
        // The next step's intro has to begin before its button counts.
        await page.waitForTimeout(2_600)
      }
      await expect(page.getByRole("heading", { name: "Ace is moving in" })).toBeFocused()
      expect(asked, "no link before the box is ready").toEqual([])

      await mock(page, READY)
      await fakeBox(page)
      await expect(page.getByRole("heading", { name: "Ace is here" })).toBeVisible()
      await shot(page, `meet-here-${device}.png`)
      await expect(page.getByRole("heading", { name: "Chat with Ace" })).toBeVisible()
      expect(asked).toHaveLength(1)
      expect(asked[0]).toContain('"page":"setup"')
      expect(asked[0]).toContain('"autonomy":"full"')

      // Back leads to the build, not into the forward again.
      await page.goBack()
      await expect(page.getByRole("link", { name: "Go to Ace" })).toBeVisible()
    })

    test("Skip can be clicked and the introduction is accessible", async ({ page }) => {
      await mock(page, BUILDING)
      await page.goto(MEET)
      await expect(button(page, "Let's go")).toBeVisible()
      await expectNoAxeViolations(page)
      await button(page, "Skip").click()
      await expect(page.getByRole("heading", { name: "Ace is moving in" })).toBeVisible()
    })
  })

for (const [name, path] of [
  ["introduction", MEET],
  ["build page", BUILD],
] as const)
  test(`${name}: the progress keeps moving, but never past what the build has finished`, async ({
    page,
  }) => {
    await seen(page)
    await page.clock.install()
    await mock(page, { ...BUILDING, steps: steps(2, 0) })
    await page.goto(path)
    await expect(bar(page)).toBeVisible()
    let last = await share(page)
    expect(last).toBeGreaterThanOrEqual(30)
    for (let i = 0; i < 10; i++) {
      await page.clock.runFor(10_000)
      const next = await share(page)
      expect(next).toBeGreaterThan(last)
      last = next
    }
    await page.clock.fastForward(3_600_000)
    expect(await share(page)).toBeLessThan(95)
    if (path === BUILD) return
    await mock(page, { ...READY, boxes: [{ ...fresh, openable: false }] })
    await page.clock.runFor(3_000)
    await expect.poll(() => share(page)).toBeGreaterThanOrEqual(95)
    expect(await share(page)).toBeLessThan(100)
  })

test("a reload goes on at the same step, a new tab after the introduction waits", async ({
  page,
  context,
}) => {
  await mock(page, BUILDING)
  await page.goto(MEET)
  await button(page, "Let's go").click()
  await expect(page.getByText("You say", { exact: true })).toBeVisible()
  await page.reload()
  await expect(button(page, "Continue")).toBeVisible()
  await expect(button(page, "Let's go")).toHaveCount(0)
  await button(page, "Skip").click()
  await expect(page.getByRole("heading", { name: "Ace is moving in" })).toBeVisible()
  await page.close()

  const tab = await context.newPage()
  await mock(tab, BUILDING)
  await tab.goto(MEET)
  await expect(tab.getByRole("heading", { name: "Ace is moving in" })).toBeVisible()
  await tab.goto(BUILD)
  await expect(tab.getByRole("link", { name: "Go to Ace" })).toBeVisible()
})

test("a box that is ready before the introduction ends opens right after it", async ({ page }) => {
  const asked = askedLinks(page)
  await mock(page, READY)
  await fakeBox(page)
  await page.goto(MEET)
  await expect(page.getByText("Your Agentbox is ready")).toBeVisible()
  await page.waitForTimeout(1_000)
  expect(asked, "the introduction is not cut short").toEqual([])
  await button(page, "Skip").click()
  await expect(page.getByRole("heading", { name: "Chat with Ace" })).toBeVisible({ timeout: 1_300 })
  expect(asked[0], "skipped, so no answer to pass on").not.toContain("autonomy")
})

test("going on without Ace is passed on to the box", async ({ page }) => {
  const asked = askedLinks(page)
  await seen(page, 2)
  await mock(page, READY)
  await fakeBox(page)
  await page.goto(MEET)
  await button(page, "Continue without Ace").click()
  await expect(button(page, "Continue")).toBeVisible()
  await button(page, "Skip").click()
  await expect(page.getByRole("heading", { name: "Chat with Ace" })).toBeVisible()
  expect(asked[0]).toContain('"autonomy":"off"')
})

test("a build that fails leaves the introduction and offers a new start", async ({ page }) => {
  await mock(page, BUILDING)
  await page.goto(MEET)
  await expect(button(page, "Let's go")).toBeVisible()
  await mock(page, {
    boxes: [building({ setup: NEW_SETUP, state: "failed", error: "The server did not start." })],
    steps: steps(1, 5, "failed"),
  })
  await expect(page).toHaveURL(/\/boxes\/provisioning\?id=b1$/)
  await expect(button(page, "Build it again")).toBeVisible()
  await expect(page.getByRole("link", { name: "Contact support" })).toBeVisible()
  await expect(page.getByRole("link", { name: /Ace/ })).toHaveCount(0)
})

test("a link that fails can be tried again", async ({ page }) => {
  await seen(page)
  await mock(page, READY)
  await page.goto(MEET)
  await expect(page.getByRole("alert").filter({ hasText: /\w/ })).toBeVisible()
  await expect(page.getByText("Your Agentbox is ready, but it did not open.")).toBeVisible()
  await expect(page.getByRole("link", { name: "Contact support" })).toBeVisible()
  await expectNoAxeViolations(page)
  await fakeBox(page)
  await button(page, "Try again").click()
  await expect(page.getByRole("heading", { name: "Chat with Ace" })).toBeVisible()
})

for (const [why, scenario] of [
  ["without the new journey", { ...BUILDING, journey: false }],
  ["without a payment", { boxes: [requested()], steps: steps(0, 0, "pending") }],
  ["after the setup", { boxes: [box({ createdAt: at(-9) })], steps: steps(5, 8) }],
] as const)
  test(`${why}, the introduction leads to the build page`, async ({ page }) => {
    await mock(page, scenario as Omit<Scenario, "id" | "see">)
    await page.goto(MEET)
    await expect(page).toHaveURL(/\/boxes\/provisioning\?id=b1$/)
  })
