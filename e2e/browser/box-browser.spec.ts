import { expect, test } from "@playwright/test"

const stream = (script: string) => ({
  contentType: "text/html",
  body: `<div id="noVNC_container" tabindex="0">Chrome</div><script>
    const state = (value) => parent.postMessage({ action: "connection_state", value }, "*")
    ${script}</script>`,
})

test("the box's browser shows only the picture, without bars where a mouse is used", async ({
  page,
  isMobile,
}) => {
  const request = page.waitForRequest("**/browser/stream/**")
  await page.goto("/browser/")
  const settings = new URL((await request).url()).searchParams
  // A phone looks at the box's screen as it is, a window with a mouse gives it its own shape.
  expect(settings.get("resize")).toBe(isMobile ? "scale" : "remote")
  // Reading the clipboard on the first click makes the browser ask and takes the keyboard away.
  expect(settings.get("clipboard_seamless")).toBe("false")
  await expect(page.frameLocator("iframe").getByText("Sign in to GitHub")).toBeVisible()
  await expect(page.getByRole("status")).toHaveCount(0)
  if (isMobile) return
  // "remote" does not scale the pointer, so the frame has to be exactly the box's screen: 1600 wide, scaled as a whole.
  for (const [width, height, screen] of [
    [1440, 900, 1000],
    [1728, 997, 924],
    [2560, 1300, 814],
  ] as const) {
    await page.setViewportSize({ width, height })
    const size = () =>
      page.locator("iframe").evaluate((f: HTMLIFrameElement) => {
        const { x, y, width, height } = f.getBoundingClientRect()
        const covers =
          x <= 0 && y <= 0 && x + width >= innerWidth - 0.5 && y + height >= innerHeight - 0.5
        return { inner: [f.contentWindow?.innerWidth, f.contentWindow?.innerHeight], covers }
      })
    await expect.poll(size).toEqual({ inner: [1600, screen], covers: true })
  }
})

test("it connects again by itself when the stream stops", async ({ page }) => {
  let visits = 0
  await page.route("**/browser/stream/**", (route) => {
    visits++
    if (visits === 1)
      return route.fulfill(stream('state("connected"); setTimeout(state, 500, "disconnected")'))
    if (visits === 2) return route.fulfill({ status: 502, body: "" })
    return route.fulfill(stream('state("connected")'))
  })
  await page.goto("/browser/")
  await expect(page.getByRole("status")).toHaveText("Connecting to the browser again")
  await expect(page.getByRole("status")).toHaveCount(0, { timeout: 10_000 })
  expect(visits).toBe(3)
})

test("pasting brings the text to the box before the keys", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  await page.route("**/browser/stream/**", (route) =>
    route.fulfill(
      stream(`window.seen = []
        const box = document.getElementById("noVNC_container")
        addEventListener("message", (e) => e.data.action && seen.push(e.data.value))
        box.addEventListener("keydown", (e) => seen.push(e.key))
        box.focus()
        state("connected")`),
    ),
  )
  await page.goto("/browser/")
  await expect(page.getByRole("status")).toHaveCount(0)
  const frame = page.frames()[1]
  await page.evaluate(() => navigator.clipboard.writeText("max@example.com"))
  await page.keyboard.press("Control+v")
  const seen = await frame?.evaluate(() => (window as unknown as { seen: string[] }).seen)
  expect(seen?.slice(-2)).toEqual(["max@example.com", "v"])
})

/** A stream with KasmVNC's canvas, which writes down the clicks, keys and scrolls it gets. */
const canvasStream = stream(`window.seen = []
  const box = document.getElementById("noVNC_container")
  box.innerHTML = '<canvas width="1600" height="900"></canvas>'
  const canvas = box.firstChild
  const at = (e) => Math.round(e.clientX) + "," + Math.round(e.clientY)
  canvas.addEventListener("mousedown", (e) => seen.push("click " + at(e)))
  canvas.addEventListener("keydown", (e) => seen.push(e.key))
  canvas.addEventListener("wheel", (e) => seen.push("scroll " + Math.sign(e.deltaY)))
  state("connected")`)

test.describe("on a phone", () => {
  test.skip(({ isMobile }) => !isMobile, "touch only")

  test.beforeEach(async ({ page }) => {
    await page.route("**/browser/stream/**", (route) => route.fulfill(canvasStream))
    await page.goto("/browser/")
    await expect(page.getByRole("status")).toHaveCount(0)
  })

  const seen = (page: import("@playwright/test").Page) =>
    page.frames()[1]?.evaluate(() => (window as unknown as { seen: string[] }).seen)
  const forget = (page: import("@playwright/test").Page) =>
    page.frames()[1]?.evaluate(() => (window as unknown as { seen: string[] }).seen.splice(0))

  /** A click within a pixel of where it belongs: the stand-in rounds what it gets. */
  const expectClick = (click: string | undefined, [x, y]: number[]) => {
    const [, cx, cy] = click?.match(/^click (\d+),(\d+)$/) ?? []
    expect(Math.abs(Number(cx) - (x ?? 0))).toBeLessThanOrEqual(1)
    expect(Math.abs(Number(cy) - (y ?? 0))).toBeLessThanOrEqual(1)
  }

  /** The pixel of the box's screen that is under a point of the window, read from the frame's place. */
  const pixelAt = (page: import("@playwright/test").Page, x: number, y: number) =>
    page.locator("iframe").evaluate(
      (f, [x, y]) => {
        const r = f.getBoundingClientRect()
        const scale = r.width / 1600
        return [(x - r.left) / scale, (y - r.top) / scale]
      },
      [x, y] as const,
    )

  test("the screen stays 1600 wide, shown readable, and a tap clicks under the finger", async ({
    page,
  }) => {
    const width = await page.locator("iframe").evaluate((f) => f.getBoundingClientRect().width)
    // Readable: 600 of the screen's pixels across the phone, not all 1600.
    expect(width).toBeCloseTo((1600 * 390) / 600, 0)
    const expected = await pixelAt(page, 130, 200)
    await page.touchscreen.tap(130, 200)
    await expect.poll(() => seen(page)).toHaveLength(1)
    expectClick((await seen(page))?.[0], expected)
  })

  test("two fingers zoom in, and a tap still lands under the finger", async ({ page }) => {
    const before = await page.locator("iframe").evaluate((f) => f.getBoundingClientRect().width)
    const cdp = await page.context().newCDPSession(page)
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", spread: number) =>
      cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints:
          type === "touchEnd"
            ? []
            : [
                { x: 195 - spread, y: 400, id: 0 },
                { x: 195 + spread, y: 400, id: 1 },
              ],
      })
    await touch("touchStart", 40)
    for (const spread of [60, 80, 100, 120]) await touch("touchMove", spread)
    await touch("touchEnd", 0)
    const after = await page.locator("iframe").evaluate((f) => f.getBoundingClientRect().width)
    expect(after).toBeGreaterThan(before * 2)
    // Zooming is this page's business: the box saw no click, key or Ctrl+wheel.
    expect(await seen(page)).toEqual([])
    await forget(page)
    const expected = await pixelAt(page, 300, 500)
    await page.touchscreen.tap(300, 500)
    await expect.poll(() => seen(page)).toHaveLength(1)
    expectClick((await seen(page))?.[0], expected)
  })

  test("the keyboard button brings a field whose text goes to the box as keys", async ({
    page,
  }) => {
    await page.getByRole("button", { name: "Show the keyboard" }).tap()
    await expect(page.getByRole("textbox", { name: "Type into the browser" })).toBeFocused()
    await page.keyboard.type("Jörg@müller.de")
    await page.keyboard.press("Backspace")
    await page.keyboard.press("Enter")
    await page.getByRole("button", { name: "Tab" }).tap()
    await expect.poll(() => seen(page)).toEqual([..."Jörg@müller.de", "Backspace", "Enter", "Tab"])
    // Still typing: the Tab button did not take the keyboard away.
    await expect(page.getByRole("textbox", { name: "Type into the browser" })).toBeFocused()
    await page.getByRole("button", { name: "Hide the keyboard" }).tap()
    await expect(page.getByRole("button", { name: "Show the keyboard" })).toBeVisible()
  })

  test("text is pasted by hand where the clipboard cannot be read", async ({ page }) => {
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", { value: undefined })
    })
    await page.getByRole("button", { name: "Paste" }).tap()
    await page.getByRole("textbox", { name: "Text to paste" }).fill("s3cr€t!")
    await page.getByRole("button", { name: "Type it in" }).tap()
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await expect.poll(() => seen(page)).toEqual([..."s3cr€t!"])
  })

  test("a finger that cannot move the picture further scrolls the page on the box", async ({
    page,
  }) => {
    const cdp = await page.context().newCDPSession(page)
    const move = (type: "touchStart" | "touchMove" | "touchEnd", y: number) =>
      cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: type === "touchEnd" ? [] : [{ x: 200, y, id: 0 }],
      })
    await move("touchStart", 500)
    for (const y of [480, 440, 400, 360]) await move("touchMove", y)
    await move("touchEnd", 0)
    const events = (await seen(page)) ?? []
    expect(events.length).toBeGreaterThan(0)
    expect(new Set(events)).toEqual(new Set(["scroll 1"]))
  })
})
