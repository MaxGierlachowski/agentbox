// After new.mjs: signing in from outside over a domain of the owner, with the proxies of the guides in front of the box.
// door.sh gives this machine the name and a certificate that it trusts, and starts this.
import { spawn } from "node:child_process"
import { writeFileSync } from "node:fs"
import {
  askDomain,
  BOX,
  check,
  device,
  done,
  lan,
  log,
  onBoard,
  Session,
  settings,
  sh,
  signInFrom,
  sleep,
  step,
} from "./lib.mjs"

const HOST = "box.people-test.example.org"
const owner = await Session.signIn(process.env.LOGIN ?? "max@example.test")
const { targets } = await owner.call("signin/door")
log("targets", JSON.stringify(targets))
const max = await lan("max")
await max
  .context()
  .addCookies(
    owner.cookie
      .split("; ")
      .map((c) => ({ name: c.split("=")[0], value: c.split("=").slice(1).join("="), url: BOX })),
  )
await max.goto(`${BOX}/hermes/`)
await onBoard(max)
await settings(max, "signin")

const ask = askDomain(max)
for (const [want, domain] of [
  ["name", "box.does-not-exist-people-test.example.org"],
  ["unreachable", "192.0.2.1.sslip.io"],
  ["certificate", "wrong.host.badssl.com"],
  ["certificate", "self-signed.badssl.com"],
  ["other", "example.com"],
])
  await step(`A8 the check says "${want}" for ${domain}`, async () => {
    const [is, text] = await ask(domain)
    await max.shot(`20-door-${domain}`)
    check(is === want, `${is}: ${text}`)
    return text
  })

/** Something in front of the box at port 443, with a certificate the box trusts (door.sh): caddy or nginx. */
async function front(kind, text) {
  writeFileSync(`/root/front.${kind}`, text)
  const run =
    kind === "caddy"
      ? spawn(
          sh(
            "command -v caddy || ls /opt/agentbox/vendor/caddy*/caddy /opt/agentbox/vendor/caddy/*/caddy 2>/dev/null | head -1",
          ),
          ["run", "--adapter", "caddyfile", "--config", "/root/front.caddy"],
          {
            stdio: "ignore",
            env: {
              ...process.env,
              HOME: "/tmp/front",
              XDG_CONFIG_HOME: "/tmp/front",
              XDG_DATA_HOME: "/tmp/front",
            },
          },
        )
      : spawn("nginx", ["-c", "/root/front.nginx", "-g", "daemon off;"], { stdio: "ignore" })
  await sleep(2500)
  check(run.exitCode === null, `${kind} did not start`)
  return {
    stop: async () => {
      run.kill()
      await sleep(1000)
    },
  }
}
const caddyfile = (sites) => `{\n  admin off\n  auto_https disable_redirects\n}\n${sites}\n`
const site = (inner, name = HOST) =>
  `${name} {\n  tls /root/ca/door.crt /root/ca/door.key\n${inner}\n}`
const outside = async (host) => {
  const seen = {}
  for (const path of [
    "/.well-known/agentbox",
    "/",
    "/login/",
    "/hermes/",
    "/api/auth/me",
    "/api/rpc/members/list",
    "/hermes/api/sessions",
    "/api/join/look",
    "/healthz",
    "/browser/",
  ]) {
    const res = await fetch(`https://${host}${path}`, { redirect: "manual" })
    seen[path] = res.status
    if (path === "/") seen.leads = res.headers.get("location")
  }
  return seen
}
/** What somebody gets who sends another name than the domain (A14): the status and size of the box's own pages.
 *  Caddy answers a name it does not know with an empty 200. */
const otherName = () =>
  Object.fromEntries(
    ["/login/", "/hermes/", "/api/auth/me", "/setup/"].map((path) => [
      path,
      sh(
        `curl -sk -m 15 -o /dev/null -w '%{http_code}:%{size_download}' -H 'Host: other.example' https://${HOST}${path} || true`,
      ),
    ]),
  )
const shut = (seen) =>
  Object.values(seen).every((said) => /^200:0$/.test(said) || /^[45](?!01)/.test(said))
// A tunnel ends on the box itself and keeps the name, like `service: http://127.0.0.1:8080` of cloudflared.
const box = await front("caddy", caddyfile(site(`  reverse_proxy ${targets.local}`)))
await step("A3 A8 a tunnel to the local address, as the guide says", async () => {
  const [is, text] = await ask(HOST)
  await max.shot("21-door-ok")
  check(is === "ok", `${is}: ${text}`)
  const seen = await outside(HOST)
  log("   ", JSON.stringify(seen))
  check(
    seen["/.well-known/agentbox"] === 200 && seen.leads?.includes(`#server=${HOST}`),
    "the two ways",
  )
  for (const [path, status] of Object.entries(seen))
    if (!["/", "/.well-known/agentbox", "leads"].includes(path))
      check(status === 404, `${path}: ${status}`)
})
await step("A14 a tunnel to the local address: another name in the request reaches nothing", () => {
  const seen = otherName()
  check(shut(seen), JSON.stringify(seen))
  return JSON.stringify(seen)
})
let page
await step("A3 signing in from outside with address, mail and password (computer)", async () => {
  let took
  ;[page, took] = await signInFrom(HOST, "outside")
  await page.shot("22-outside")
  return `${took} ms to the board`
})
await step("A3 the same on a phone", async () => {
  const [phone, took] = await signInFrom(HOST, "outside phone", { phone: true })
  await phone.context().close()
  return `${took} ms to the board`
})
await step("A3 the domain itself leads to the app with the server entered", async () => {
  const fresh = await device("domain")
  // Followed by hand: the web app of this run is only served for an address that is opened directly.
  const { headers } = await fetch(`https://${HOST}/`, { redirect: "manual" })
  await fresh.goto(headers.get("location"))
  await fresh
    .id("signin-server")
    .getByText("Werkstatt")
    .waitFor({ timeout: 30_000 })
    .catch(async (e) => {
      await fresh.shot("23-fail")
      throw e
    })
  await fresh.context().close()
})
await step("A7 signed out and in again: the same person and no second device", async () => {
  const devices = async () =>
    (await owner.call("devices/list")).map((d) => `${d.name} ${d.person?.name}`).sort()
  const before = await devices()
  await settings(page, "accounts").catch(() => {})
  await page.shot("24-accounts")
  await page.id("account-remove").click()
  await page.waitForURL(/signin/, { timeout: 30_000 })
  await page.shot("25-signed-out")
  const between = await devices()
  const [again] = await signInFrom(HOST, "outside", {}, page)
  await settings(again, "profile")
  const head = await again.id("profile-head").innerText()
  const after = await devices()
  log(
    "    before",
    before.join(" | "),
    "/ signed out",
    between.join(" | "),
    "/ again",
    after.join(" | "),
  )
  check(head.includes("Max") && after.length === before.length, head)
})
await box.stop()

const app = {}
await step("A8 the guides of the app name the domain", async () => {
  await ask(HOST)
  for (const kind of ["caddy", "nginx"]) {
    await max.id(`guide-${kind}`).click()
    app[kind] = await max.id("guide-config").innerText()
    writeFileSync(`/root/guide-${kind}`, app[kind])
    check(app[kind].includes(HOST), app[kind])
  }
})
// Everything as copied; only the certificate is one that this machine made.
const nginx = (servers) => `events {}\nhttp {\n${servers}\n}\n`
const cert = "ssl_certificate /root/ca/door.crt;\n ssl_certificate_key /root/ca/door.key;"
const setup = {
  caddy: `  reverse_proxy ${targets.lan} {\n    header_up Host ${HOST}\n    transport http {\n      tls_insecure_skip_verify\n    }\n  }`,
  nginx: (name) =>
    nginx(
      `server { listen 443 ssl default_server;\n${cert}\nlocation / {\nproxy_pass ${targets.lan};\nproxy_set_header Host ${name};\n} }`,
    ),
}
const ways = [
  [
    "Caddy as the app says",
    "caddy",
    () => caddyfile(app.caddy.replace(/\{\n/, "{\n  tls /root/ca/door.crt /root/ca/door.key\n")),
  ],
  [
    "nginx as the app says",
    "nginx",
    () =>
      nginx(
        app.nginx
          .replace(/\s*ssl_certificate.*;/g, "")
          .replace(/(listen [^;]*443 ssl[^;]*;)/, `$1\n${cert}`),
      ),
  ],
  ["Caddy as the setup says", "caddy", () => caddyfile(site(setup.caddy))],
  ["the same in a site for every name", "caddy", () => caddyfile(site(setup.caddy, ":443"))],
  ["nginx as the setup says", "nginx", () => setup.nginx(HOST)],
]
for (const [name, kind, text] of ways)
  await step(`A8 A14 ${name}`, async () => {
    const run = await front(kind, text())
    try {
      const { result: is, message: said } = await owner.call("signin/checkDoor")
      check(is === "ok", `${is}: ${said}`)
      const open = await outside(HOST)
      for (const [path, status] of Object.entries(open))
        if (!["/", "/.well-known/agentbox", "leads"].includes(path))
          check(status === 404, `${path}: ${status}`)
      const other = otherName()
      check(shut(other), `another name: ${JSON.stringify(other)}`)
      return JSON.stringify(other)
    } finally {
      await run.stop()
    }
  })
// What the guides must not be: here another name does reach the box.
for (const [name, kind, text] of [
  [
    "Caddy with the visitor's name in a site for every name",
    "caddy",
    caddyfile(site(setup.caddy.replace(/header_up.*/, "header_up Host {hostport}"), ":443")),
  ],
  ["nginx with $host", "nginx", setup.nginx("$host")],
])
  await step(`A14 ${name}: what the box says and what is open`, async () => {
    const run = await front(kind, text)
    try {
      const { result: is, message: said } = await owner.call("signin/checkDoor")
      return `${is}: ${said} / from outside ${JSON.stringify(await outside(HOST))} / another name ${JSON.stringify(otherName())}`
    } finally {
      await run.stop()
    }
  })
await done()
