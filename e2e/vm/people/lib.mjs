// Several people on a real box, each in a browser of their own: in the box's network or on a device that
// reaches it over iroh. Runs as root on the box (playwright-core in /root/pw). See README.md.
import { execSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { extname, join } from "node:path"

process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0"
const { chromium } = createRequire("/root/pw/x.js")(process.env.PW ?? "playwright-core")
export const BOX = process.env.BOX ?? "https://127.0.0.1:8443"
/** The web app as GitHub Pages serves it, from `scripts/build-pages.mjs` of agentbox-ui. */
const SITE = process.env.SITE ?? "/root/src/agentbox-ui/_site"
export const APP = "https://maxgierlachowski.github.io/agentbox-ui/app/"
export const PASSWORD = "correct horse battery staple"
const SHOTS = process.env.SHOTS ?? "/root/shots"
mkdirSync(SHOTS, { recursive: true })

const start = Date.now()
export const since = () => ((Date.now() - start) / 1000).toFixed(1)
export const log = (...text) => console.log(since(), ...text)
export const sh = (command) => execSync(command, { encoding: "utf8", shell: "/bin/bash" }).trim()
export const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

const failed = []
const pages = new Map()
/** One criterion: says how it went and goes on. */
export async function step(name, run) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return
  const from = Date.now()
  try {
    const note = await run()
    log(`PASS ${name} (${Date.now() - from} ms)${note ? ` -- ${note}` : ""}`)
  } catch (err) {
    failed.push(name)
    log(`FAIL ${name}: ${err.message.replace(/\s+/g, " ").slice(0, 500)}`)
    for (const [page, p] of pages)
      await p.shot(`fail-${failed.length}-${page.replaceAll(" ", "-")}`).catch(() => {})
  }
}
export function check(ok, text) {
  if (!ok) throw new Error(text)
}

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
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
}

let browser
const open = async () =>
  (browser ??= await chromium.launch({
    executablePath: "/usr/bin/google-chrome",
    // The web app comes from the internet, the domain of door.mjs lies in the home network.
    args: [
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--disable-features=LocalNetworkAccessChecks",
    ],
  }))

const COMMON = { locale: "de-DE", ignoreHTTPSErrors: true, viewport: { width: 1280, height: 860 } }
const context = async (name, options) =>
  ready(
    name,
    await (await open()).newContext({
      ...COMMON,
      permissions: ["clipboard-read", "clipboard-write"],
      ...options,
    }),
  )

/** A browser that keeps everything in `dir`: push works only there. */
export async function profile(name, dir, origin) {
  const ctx = await chromium.launchPersistentContext(dir, {
    ...COMMON,
    executablePath: "/usr/bin/google-chrome",
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
    ignoreDefaultArgs: [
      "--disable-background-networking",
      "--disable-component-extensions-with-background-pages",
    ],
  })
  await ctx.grantPermissions(["notifications"], { origin })
  return ready(name, ctx)
}

async function ready(name, ctx) {
  ctx.setDefaultTimeout(20_000)
  const page = await ctx.newPage()
  page.on("dialog", (d) => d.accept())
  page.on("pageerror", (e) => log(`  [${name}] page error: ${e.message.slice(0, 160)}`))
  /** The picture and, beside it, the words. */
  page.shot = async (file) => {
    await page.screenshot({ path: join(SHOTS, `${file}.png`) })
    writeFileSync(
      join(SHOTS, `${file}.txt`),
      `${page.url().replace(/#.*/, "")}\n${await page.locator("body").innerText()}\n`,
    )
  }
  pages.set(name, page)
  page.on("close", () => pages.delete(name))
  page.id = (id) => page.getByTestId(id).filter({ visible: true }).first()
  return page
}

/** A browser in the box's network. */
export const lan = (name, options) => context(name, options)

/** A device outside: the public web app, which reaches the box only over iroh. `at`: a build for the root of an address. */
export async function device(name, { phone = false, site = SITE, at, ...options } = {}) {
  const page = await context(name, {
    serviceWorkers: "block",
    ...(phone && { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }),
    ...options,
  })
  page.site = site // Another version of the app later on: same address, same storage.
  const root = at ?? "https://maxgierlachowski.github.io/agentbox-ui/"
  await page.route(`${root}**`, (route) => {
    const path = route
      .request()
      .url()
      .slice(root.length)
      .replace(/[?#].*/, "")
    let file = join(page.site, path)
    if (!extname(path) || !existsSync(file))
      file = join(page.site, at ? "index.html" : "app/index.html")
    return route.fulfill({
      contentType: TYPES[extname(file)] ?? "application/octet-stream",
      body: readFileSync(file),
    })
  })
  return page
}

const cookieOf = (res) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ")
/** Somebody signed in on the box, without a page. */
export class Session {
  constructor(cookie) {
    this.cookie = cookie
  }
  static async signIn(login, password = PASSWORD) {
    const res = await raw("/api/auth/login", { login, password })
    if (res.status === 429) {
      await sleep(12_000)
      return Session.signIn(login, password)
    }
    if (!res.ok) throw new Error(`login ${login}: ${res.status} ${await res.text()}`)
    return new Session(cookieOf(res))
  }
  static of = async (page) =>
    new Session((await page.context().cookies(BOX)).map((c) => `${c.name}=${c.value}`).join("; "))
  fetch(path, body, method = body === undefined ? "GET" : "POST") {
    return raw(path, body, { cookie: this.cookie }, method)
  }
  async call(procedure, input) {
    const res = await this.fetch(`/api/rpc/${procedure}`, { json: input })
    const answer = await res.json()
    if (!res.ok)
      throw Object.assign(new Error(`${procedure}: ${res.status} ${answer.json?.message}`), {
        status: res.status,
      })
    return answer.json
  }
}
export const raw = (path, body, headers = {}, method = body === undefined ? "GET" : "POST") =>
  fetch(BOX + path, {
    method,
    redirect: "manual",
    headers: { origin: BOX, "content-type": "application/json", ...headers },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  })

/** The board of the app is there. */
export const onBoard = (page, timeout = 45_000) =>
  page
    .locator(
      '[data-testid="board-columns"], [data-testid="board-pager"], [data-testid="board-empty"]',
    )
    .filter({ visible: true })
    .first()
    .waitFor({ timeout })

/** The board, past the introduction of a new device. */
export async function toBoard(page, timeout = 60_000) {
  const intro = page.locator('[data-testid^="onboarding-"]').filter({ visible: true }).first()
  await Promise.race([onBoard(page, timeout), intro.waitFor({ timeout })]).catch(() => {})
  if (!(await intro.isVisible())) return onBoard(page, 1000)
  await page.id("onb-close").click()
  return onBoard(page)
}

export async function settings(page, section, item) {
  // On a phone the settings are a page of their own, beside a computer's board a panel.
  if (page.viewportSize().width < 700)
    await page.goto(
      new URL(
        `settings?section=${section}${item ? `&item=${item}` : ""}`,
        page.url().replace(/(\/hermes\/|\/app\/|\.test\/).*/, "$1"),
      ).href,
    )
  else
    await page.evaluate(
      (hash) => {
        location.hash = hash
      },
      `settings/${section}${item ? `/${item}` : ""}`,
    )
  await page.getByTestId(`settings-section-${section}`).waitFor()
}

/** What the settings say about a domain, as the owner sees it. */
export const askDomain = (max) => async (domain) => {
  await max.id("door-domain").fill(domain)
  await max.id("door-check").click()
  const result = max.locator(
    '[data-testid^="door-"]:is([data-testid="door-ok"],[data-testid="door-name"],[data-testid="door-unreachable"],[data-testid="door-certificate"],[data-testid="door-other"])',
  )
  await sleep(300)
  await result.waitFor({ timeout: 40_000 })
  return [
    (await result.getAttribute("data-testid")).slice(5),
    (await result.innerText()).replace(/\s+/g, " "),
  ]
}
/** Somebody opens the app outside, names the server and signs in. */
export const signInFrom = async (host, name, options, known) => {
  const page = known ?? (await device(name, options))
  await page.goto(`${APP}signin`)
  await page.id("signin-login").waitFor()
  if (await page.getByTestId("signin-server-change").isVisible())
    await page.id("signin-server-change").click()
  await page.id("signin-server-address").fill(host)
  await page.id("signin-server-check").click()
  await page.id("signin-server").getByText("Werkstatt").waitFor()
  const from = Date.now()
  await page.id("signin-login").fill("max@example.test")
  await page.id("signin-password").fill(PASSWORD)
  await page.id("signin-submit").click()
  await toBoard(page, 60_000).catch(async (e) => {
    await page.shot("22-fail")
    throw e
  })
  return [page, Date.now() - from]
}

export async function done() {
  await browser?.close()
  log(failed.length ? `FAILED: ${failed.join(", ")}` : "ALL PASSED")
  process.exit(failed.length ? 1 : 0)
}
