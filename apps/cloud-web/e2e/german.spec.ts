import { expect, test } from "@playwright/test"
import { shot } from "./helpers"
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
  mockApi,
  PAST_DUE,
  type Scenario,
  steps,
  TRIAL,
} from "./mock-api"

/** The panel for a browser that prefers German: no English is left, and nothing overflows. */
test.use({ locale: "de-AT" })

/** Words of our English texts that no German one contains. */
const ENGLISH =
  /\b(the|your|you|with|and|of|is|are|for|this|box(es)? (is|are)|loading|open|sign|name of)\b/i

const SCENARIOS: Scenario[] = [
  { id: "empty", see: ["Noch keine Box", "heute wird nichts abgebucht"] },
  {
    id: "trial",
    boxes: [box({ subscription: TRIAL, silent: true, lastSeenAt: at(-25) })],
    see: ["Noch 7 Tage", "hat 25 Minuten nicht geantwortet", "Testphase, dann 29 € im Monat"],
  },
  {
    id: "past-due",
    boxes: [box({ subscription: PAST_DUE, error: "This box size is not available yet." })],
    see: ["Zahlung fehlgeschlagen", "Diese Größe gibt es noch nicht."],
  },
  { id: "ended", boxes: [box({ state: "suspended", subscription: CANCELED })], see: ["Das Abo"] },
  {
    id: "build",
    path: "/boxes/provisioning?id=b1",
    boxes: [building()],
    steps: steps(2, 1),
    installing: "your browser",
    eta: 90,
    emails: true,
    see: ["Noch etwa 2 Minuten", "Gerade: dein Browser.", "wir schreiben dir"],
  },
  { id: "new", path: "/new", see: ["Box einrichten", "Weiter zur sicheren Zahlung", "Assistenz"] },
  { id: "templates", path: "/templates", see: ["Fertige Vorlagen", "Kundenservice"] },
  { id: "access", path: "/access", boxes: [box()], see: ["Jemanden einladen", "Alle im Team"] },
  {
    id: "billing",
    path: "/billing",
    boxes: [box({ subscription: ACTIVE })],
    history: { paidCents: 2900, invoices: [invoice("1", -10)], cards: [] },
    see: ["Nächste Zahlung", "29,00 €", "Bezahlt"],
  },
  { id: "account", path: "/account", see: ["Angemeldet als ada@example.com", "Konto löschen"] },
]

for (const [device, viewport] of DEVICES)
  test.describe(device, () => {
    test.use({ viewport })
    for (const scenario of SCENARIOS)
      test(scenario.id, async ({ page }) => {
        const s = { journey: true, ...scenario }
        await checkScenario(page, s, `german-${s.id}-${device}`)
        await expect(page.locator("html")).toHaveAttribute("lang", "de")
        expect(await page.locator("body").innerText()).not.toMatch(ENGLISH)
      })
  })

test("titles, sign in and dates are German too", async ({ page }) => {
  await mockApi(page, { id: "titles", boxes: [box({ createdAt: days(-2) })], see: [] })
  await page.goto("/templates")
  await expect(page).toHaveTitle("Vorlagen · Agentbox Cloud")
  await page.getByRole("link", { name: "Abrechnung", exact: true }).click()
  await expect(page).toHaveTitle("Abrechnung · Agentbox Cloud")
  await page.unrouteAll()
  await page.goto("/login?expired=1")
  await expect(page.getByRole("heading", { name: "Willkommen zurück" })).toBeVisible()
  await expect(page.getByText("Du bist abgemeldet.")).toBeVisible()
  await shot(page, "german-login.png")
})

test("the introduction to Ace is German", async ({ page }) => {
  const setup = { claimed: true, aiConnected: false, onboardingComplete: false }
  const boxes = [building({ setup })]
  await mockApi(page, { id: "meet", journey: true, boxes, steps: steps(2, 1), see: [] })
  await page.goto("/meet?id=b1")
  await expect(page.getByText("Deine Agentbox wird eingerichtet")).toBeVisible()
  await shot(page, "german-meet.png")
  await page.getByRole("button", { name: "Überspringen" }).click()
  await expect(page.getByRole("heading", { name: "Ace zieht ein" })).toBeVisible()
  await shot(page, "german-waiting.png")
})
