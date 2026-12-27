import { expect, test } from "@playwright/test"

const stream = (script: string) => ({
  contentType: "text/html",
  body: `<div id="noVNC_container" tabindex="0">Chrome</div><script>
    const state = (value) => parent.postMessage({ action: "connection_state", value }, "*")
    ${script}</script>`,
})

test("the box's browser shows only the picture and scales the pointer with it", async ({
  page,
}) => {
  const request = page.waitForRequest("**/browser/stream/**")
  await page.goto("/browser/")
  const settings = new URL((await request).url()).searchParams
  // "remote" is KasmVNC's default and lets clicks land beside the pointer: the desktop's size is fixed.
  expect(settings.get("resize")).toBe("scale")
  // Reading the clipboard on the first click makes the browser ask and takes the keyboard away.
  expect(settings.get("clipboard_seamless")).toBe("false")
  await expect(page.frameLocator("iframe").getByText("Sign in to GitHub")).toBeVisible()
  await expect(page.getByRole("status")).toHaveCount(0)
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
