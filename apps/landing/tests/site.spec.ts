import AxeBuilder from "@axe-core/playwright"
import { expect, type Page, test } from "@playwright/test"
import { INSTALL_COMMAND, LOGIN_URL, SIGNUP_URL } from "../src/lib/site"

const PAGES = [
  "/",
  "/pricing/",
  "/compare/",
  "/use-cases/",
  "/use-cases/finance/",
  "/self-host/",
  "/changelog/",
  "/legal/",
]
const WIDTHS = [360, 390, 768, 1024, 1440]
const ORIGIN = `http://127.0.0.1:${process.env.LANDING_PORT ?? 4410}`

/** Collects console errors, page errors and requests that leave the site's origin. */
function watch(page: Page) {
  const errors: string[] = []
  const foreign: string[] = []
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text())
  })
  page.on("pageerror", (e) => errors.push(e.message))
  page.on("request", (r) => {
    const url = new URL(r.url())
    if (["http:", "https:"].includes(url.protocol) && url.origin !== ORIGIN) foreign.push(r.url())
  })
  return { errors, foreign }
}

for (const path of PAGES) {
  test.describe(`page ${path}`, () => {
    test("loads with one h1, title and description, no errors, no foreign requests", async ({
      page,
    }) => {
      const seen = watch(page)
      const res = await page.goto(path, { waitUntil: "networkidle" })
      expect(res?.status()).toBe(200)
      await expect(page.locator("h1")).toHaveCount(1)
      expect((await page.title()).length).toBeGreaterThan(10)
      const desc = await page.locator('meta[name="description"]').getAttribute("content")
      expect(desc?.length ?? 0).toBeGreaterThan(50)
      // Scroll through so lazy content would load too.
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
      await page.waitForLoadState("networkidle")
      expect(seen.errors, "console errors").toEqual([])
      expect(seen.foreign, "requests to other origins").toEqual([])
    })

    test("no horizontal overflow at any width", async ({ page }) => {
      await page.goto(path)
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 })
        const { scroll, inner, culprits } = await page.evaluate(() => {
          const inner = document.documentElement.clientWidth
          const culprits = [...document.querySelectorAll("body *")]
            .filter((el) => {
              const r = el.getBoundingClientRect()
              return r.width > 0 && r.right > inner + 1 && !el.closest("[data-allow-overflow]")
            })
            .slice(0, 5)
            .map((el) => `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 60)}`)
          return { scroll: document.documentElement.scrollWidth, inner, culprits }
        })
        expect(scroll, `scrollWidth at ${width}px (${culprits.join(" | ")})`).toBeLessThanOrEqual(
          inner,
        )
      }
    })

    test("axe finds no WCAG A/AA violations", async ({ page }) => {
      await page.goto(path)
      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze()
      const summary = results.violations.map(
        (v) =>
          `${v.id}: ${v.help} -> ${v.nodes
            .map((n) => n.target.join(" "))
            .slice(0, 4)
            .join(", ")}`,
      )
      expect(summary).toEqual([])
    })

    test("axe at 390px", async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(path)
      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze()
      expect(
        results.violations.map(
          (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 4)}`,
        ),
      ).toEqual([])
    })

    test("trial and sign in links point to the app", async ({ page }) => {
      await page.goto(path)
      const trials = page.getByRole("link", { name: /start free trial/i })
      expect(await trials.count()).toBeGreaterThan(0)
      for (const href of await trials.evaluateAll((els) =>
        els.map((e) => e.getAttribute("href")),
      )) {
        expect(href).toBe(SIGNUP_URL)
      }
      const signins = page.locator("a", { hasText: /^\s*Sign in\s*$/ })
      expect(await signins.count()).toBeGreaterThan(0)
      for (const href of await signins.evaluateAll((els) =>
        els.map((e) => e.getAttribute("href")),
      )) {
        expect(href).toBe(LOGIN_URL)
      }
    })
  })
}

test("unknown path serves the 404 page", async ({ page }) => {
  const seen = watch(page)
  const res = await page.goto("/does-not-exist/")
  expect(res?.status()).toBe(404)
  await expect(page.locator("h1")).toHaveCount(1)
  await expect(page).toHaveTitle(/not found|404/i)
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze()
  expect(results.violations.map((v) => v.id)).toEqual([])
  // The 404 status of the document itself is logged by the browser; anything else is a bug.
  expect(seen.errors.filter((e) => !e.includes("status of 404"))).toEqual([])
})

test("all internal links resolve to a page and an existing anchor", async ({ page, request }) => {
  const targets = new Map<string, Set<string>>() // href -> pages that link to it
  for (const path of [...PAGES, "/404.html"]) {
    await page.goto(path)
    const hrefs = await page
      .locator("a[href]")
      .evaluateAll((els) => els.map((e) => e.getAttribute("href") ?? ""))
    for (const href of hrefs) {
      if (!href.startsWith("/") && !href.startsWith("#")) continue
      const abs = href.startsWith("#") ? `${path === "/404.html" ? "/" : path}${href}` : href
      if (!targets.has(abs)) targets.set(abs, new Set())
      targets.get(abs)?.add(path)
    }
  }
  const broken: string[] = []
  const ids = new Map<string, string[]>()
  for (const [href, from] of targets) {
    const [pathname, hash] = href.split("#")
    const res = await request.get(pathname || "/", { maxRedirects: 0 })
    if (res.status() !== 200) {
      broken.push(`${href} (${res.status()}) from ${[...from].join(", ")}`)
      continue
    }
    if (!hash) continue
    if (!ids.has(pathname)) {
      await page.goto(pathname)
      ids.set(pathname, await page.locator("[id]").evaluateAll((els) => els.map((e) => e.id)))
    }
    if (!ids.get(pathname)?.includes(decodeURIComponent(hash)))
      broken.push(`${href} (no #${hash}) from ${[...from].join(", ")}`)
  }
  expect(broken).toEqual([])
})

test("/install.sh is served", async ({ request }) => {
  const res = await request.get("/install.sh")
  expect(res.status()).toBe(200)
  expect((await res.text()).startsWith("#!")).toBe(true)
})

test("mobile menu opens with the keyboard", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/")
  const menu = page.locator("header details")
  const summary = menu.locator("summary")
  await expect(summary).toBeVisible()
  // Tab from the start of the page until the menu button has focus.
  for (let i = 0; i < 10; i++) {
    await page.keyboard.press("Tab")
    if (await summary.evaluate((el) => el === document.activeElement)) break
  }
  await expect(summary).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(menu).toHaveAttribute("open", "")
  const pricing = menu.getByRole("link", { name: "Pricing" })
  await expect(pricing).toBeVisible()
  await page.keyboard.press("Tab")
  await expect(menu.getByRole("link").first()).toBeFocused()
  await page.keyboard.press("Shift+Tab")
  await page.keyboard.press("Enter")
  await expect(menu).not.toHaveAttribute("open", "")
})

test("FAQ items open with the keyboard", async ({ page }) => {
  for (const path of ["/", "/pricing/", "/self-host/"]) {
    await page.goto(path)
    const items = page.locator("details.faq")
    if ((await items.count()) === 0) continue
    const index = await items.evaluateAll((els) => els.findIndex((el) => !el.hasAttribute("open")))
    const closed = items.nth(index)
    const q = closed.locator("summary")
    await q.focus()
    await page.keyboard.press("Enter")
    await expect(closed).toHaveAttribute("open", "")
    await page.keyboard.press(" ")
    await expect(closed).not.toHaveAttribute("open", "")
  }
})

test("install copy button copies the command and announces it", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  await page.goto("/self-host/")
  const btn = page.getByRole("button", { name: "Copy install command" }).first()
  await btn.click()
  await expect(page.locator("[data-copy-status]").first()).toHaveText("Copied")
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(INSTALL_COMMAND)
})

test("ROI sliders update the numbers", async ({ page }) => {
  await page.goto("/")
  const worth = page.locator("[data-roi-worth]")
  const before = await worth.textContent()
  await page.locator("#roi-hours").fill("10")
  await expect(page.locator("#roi-hours-out")).toHaveText("10 h")
  await expect(page.locator("[data-roi-hours]")).toHaveText("43")
  await page.locator("#roi-rate").focus()
  await page.keyboard.press("ArrowRight")
  await expect(page.locator("#roi-rate-out")).toHaveText("€65")
  await expect(worth).toHaveText("€2,817")
  expect(before).not.toBe(await worth.textContent())
  await expect(page.locator("[data-roi-times]")).toHaveText("97 times")
})

test("compare view switch hides columns", async ({ page }) => {
  await page.goto("/compare/")
  const table = page.locator(".ct-card").first()
  const chat = table.locator(".c-chat").first()
  const diy = table.locator(".c-diy").first()
  await expect(chat).toBeVisible()
  await expect(diy).toBeVisible()
  await page.locator("label[for=cmp-v-chat]").click()
  await expect(diy).toBeHidden()
  await expect(chat).toBeVisible()
  await page.locator("label[for=cmp-v-diy]").click()
  await expect(chat).toBeHidden()
  await expect(diy).toBeVisible()
  // Keyboard: arrow keys move between the radios.
  await page.locator("#cmp-v-diy").focus()
  await page.keyboard.press("ArrowLeft")
  await expect(page.locator("#cmp-v-chat")).toBeChecked()
  await expect(diy).toBeHidden()
})

test.describe("home hero orb", () => {
  test("shows the decorative orb canvas instead of the old node diagram", async ({ page }) => {
    await page.goto("/")
    const orb = page.locator("[data-orb]")
    await expect(orb).toHaveAttribute("aria-hidden", "true")
    await expect(orb.locator("canvas")).toBeVisible()
    const size = await orb.locator("canvas").evaluate((c: HTMLCanvasElement) => [c.width, c.height])
    expect(size[0]).toBeGreaterThan(0)
    expect(size[1]).toBeGreaterThan(0)
    await expect(page.locator("#product .diagram, #product .node, #product .beams")).toHaveCount(0)
    await expect(page.getByText("Your agentbox", { exact: false }).first()).toBeAttached()
  })

  test("animates, and sits above the copy on mobile", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto("/")
    const typed = page.locator("[data-ask-text]")
    const first = await typed.textContent()
    await expect(typed).not.toHaveText(first ?? "", { timeout: 5000 })
    const orb = await page.locator("[data-orb]").boundingBox()
    const h1 = await page.locator("h1").boundingBox()
    expect(orb && h1 && orb.y < h1.y).toBe(true)
  })

  test("reduced motion shows a still frame", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.goto("/")
    const state = page.locator("[data-state]")
    const typed = page.locator("[data-ask-text]")
    await expect(state).toHaveText("Planning")
    const text = await typed.textContent()
    expect(text?.length).toBeGreaterThan(5)
    await page.waitForTimeout(1500)
    await expect(typed).toHaveText(text ?? "")
    await expect(state).toHaveText("Planning")
  })
})

test("the live demo opens from the home page without an account", async ({ page }) => {
  const seen = watch(page)
  await page.goto("/")
  await page.getByRole("link", { name: "Try the live demo" }).click()
  await expect(page.getByText("Allow once").filter({ visible: true }).first()).toBeVisible()
  await expect(page.getByText("Demo").first()).toBeVisible()
  expect(seen.foreign, "requests to other origins").toEqual([])
  await expect(page.getByRole("link", { name: "Start free trial" })).toHaveAttribute(
    "href",
    SIGNUP_URL,
  )
  // A reload starts the demo again instead of asking for a box.
  await page.reload()
  await expect(page.getByText("New chat").first()).toBeVisible()
  // Leaving it leads back to the site, not to the app's sign-in screen.
  await page.getByText("Demo", { exact: true }).first().click()
  await page.waitForURL("/")
})
