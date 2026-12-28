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
