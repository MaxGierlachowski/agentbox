// Updates a throwaway box the way a phone or desktop app of the new version does: the page of agentbox-ui NEW is put in
// front of the box's older backend, then the card is pressed. Before: e2e/vm/projects.mjs fill (makes /root/cookie).
//   node update.cjs <dir of the unpacked agentbox-ui tarball>
const { chromium } = require("/root/pw/node_modules/playwright-core"),
  fs = require("fs"),
  path = require("path")
const B = "https://127.0.0.1:8443",
  OUT = "/root/shots",
  ui = path.resolve(process.argv[2]),
  web = path.join(ui, "app/dist-web")
fs.mkdirSync(OUT, { recursive: true })
const t0 = Date.now(),
  log = (...x) => console.log(((Date.now() - t0) / 1000).toFixed(1), ...x)
const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".ttf": "font/ttf",
}
;(async () => {
  const { renderIndex, withBasePath, needsBasePath } = await import(
    path.join(ui, "server/src/page.mjs")
  )
  const browser = await chromium.launch({
    executablePath: "/usr/bin/google-chrome-stable",
    args: ["--no-sandbox"],
  })
  const ctx = await browser.newContext({
    ignoreHTTPSErrors: true,
    locale: "de-DE",
    serviceWorkers: "block",
    viewport: { width: 1440, height: 900 },
  })
  const [name, ...v] = fs.readFileSync("/root/cookie", "utf8").split("; ")[0].split("=")
  await ctx.addCookies([{ name, value: v.join("="), url: B }])
  const page = await ctx.newPage()
  page.on("dialog", (d) => {
    log("dialog", d.message())
    d.accept()
  })
  page.on("pageerror", (e) => log("PAGEERROR", e.message.slice(0, 200)))
  await page.route(`${B}/hermes/**`, (route) => {
    const p = new URL(route.request().url()).pathname.slice("/hermes/".length)
    if (p.startsWith("api/") || route.request().method() !== "GET") return route.continue()
    const file = p && fs.existsSync(path.join(web, p)) ? p : "index.html",
      raw = fs.readFileSync(path.join(web, file))
    const body =
      file === "index.html"
        ? renderIndex(raw.toString(), {
            basePath: "/hermes",
            auth: "proxy",
            pairingUrl: "/devices/",
          })
        : needsBasePath(file)
          ? withBasePath(raw.toString(), "/hermes")
          : raw
    route.fulfill({ body, contentType: TYPES[path.extname(file)] ?? "application/octet-stream" })
  })
  await page.goto(`${B}/hermes/`)
  const seen = new Set(),
    end = Date.now() + 100000
  let pressed = false
  while (Date.now() < end) {
    for (const id of ["tour-close"])
      await page
        .getByTestId(id)
        .click({ timeout: 100 })
        .catch(() => {})
    for (const id of ["backend-version-hint", "box-update-progress"]) {
      const text = (
        await page
          .getByTestId(id)
          .innerText({ timeout: 100 })
          .catch(() => "")
      ).replace(/\s+/g, " ")
      if (text && !seen.has(text)) {
        seen.add(text)
        log(id, "|", text)
        await page.screenshot({ path: `${OUT}/update-${seen.size}.png` })
      }
    }
    if (!pressed && (await page.getByTestId("box-update-now").count())) {
      await page.getByTestId("box-update-now").click()
      pressed = true
      log("pressed")
    }
    const toast = await page.getByText("Deine Agentbox ist aktuell").count()
    if (toast) {
      log("DONE: Deine Agentbox ist aktuell")
      await page.screenshot({ path: `${OUT}/update-done.png` })
      break
    }
    await page.waitForTimeout(300)
  }
  if (!pressed) {
    log("no card", (await page.locator("body").innerText()).slice(0, 600))
    await page.screenshot({ path: `${OUT}/none.png` })
  }
  await browser.close()
})()
