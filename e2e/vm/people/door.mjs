// After new.mjs: signing in from outside over a domain of the owner. The domain leads here through Cloudflare's quick
// tunnel (a real name, a real certificate), which ends at the box or at a proxy in front of it. Needs /root/cloudflared.
import { spawn } from "node:child_process"
import { writeFileSync } from "node:fs"
import { askDomain, BOX, check, device, done, lan, log, onBoard, Session, settings, sh, signInFrom, sleep, step } from "./lib.mjs"

const owner = await Session.signIn("max@example.test")
const { targets } = await owner.call("signin/door")
log("targets", JSON.stringify(targets))
const max = await lan("max")
await max.context().addCookies(owner.cookie.split("; ").map((c) => ({ name: c.split("=")[0], value: c.split("=").slice(1).join("="), url: BOX })))
await max.goto(`${BOX}/hermes/`)
await onBoard(max)
await settings(max, "signin")

const ask = askDomain(max)
for (const [want, domain] of [["name", "box.does-not-exist-people-test.example.org"], ["unreachable", "portquiz.net"], ["certificate", "wrong.host.badssl.com"], ["certificate", "self-signed.badssl.com"], ["other", "example.com"]])
  await step(`A8 the check says "${want}" for ${domain}`, async () => {
    const [is, text] = await ask(domain)
    await max.shot(`20-door-${domain}`)
    check(is === want, `${is}: ${text}`)
    return text
  })

/** A public https name that leads to `target`. */
async function tunnel(target) {
  const run = spawn("/root/cloudflared", ["tunnel", "--no-autoupdate", "--url", target], { stdio: ["ignore", "ignore", "pipe"] })
  let said = ""
  run.stderr.on("data", (d) => { said += d })
  for (let i = 0; i < 60; i++) {
    await sleep(500)
    const host = said.match(/https:\/\/([a-z0-9-]+\.trycloudflare\.com)/)?.[1]
    if (host && said.includes("Registered tunnel connection")) return { host, stop: () => run.kill() }
  }
  run.kill()
  throw new Error(`no tunnel: ${said.slice(-300)}`)
}
const known = (host) => sleep(4000).then(() => sh(`for i in $(seq 30); do getent hosts ${host} >/dev/null && break; sleep 1; done; getent hosts ${host} | head -1`))
const outside = async (host) => {
  const seen = {}
  for (const path of ["/.well-known/agentbox", "/", "/login/", "/hermes/", "/api/auth/me", "/api/rpc/members/list", "/hermes/api/sessions", "/api/join/look", "/healthz", "/browser/"]) {
    const res = await fetch(`https://${host}${path}`, { redirect: "manual" })
    seen[path] = res.status
    if (path === "/") seen.leads = res.headers.get("location")
  }
  return seen
}
/** What somebody gets who sends another name than the domain (A14): the status and size of the box's own pages.
 *  Caddy answers a name it does not know with an empty 200. */
const otherName = (url) => Object.fromEntries(["/login/", "/hermes/", "/api/auth/me", "/setup/"].map((path) => [path, sh(`curl -sk -m 15 -o /dev/null -w '%{http_code}:%{size_download}' -H 'Host: other.example' ${url}${path} || true`)]))
const shut = (seen) => Object.values(seen).every((said) => said.endsWith(":0") && !said.startsWith("3") || /^[45](?!01)/.test(said))
const box = await tunnel(targets.local)
await known(box.host)
await step("A3 A8 Cloudflare Tunnel, as the guide says", async () => {
  const [is, text] = await ask(box.host)
  await max.shot("21-door-ok")
  check(is === "ok", `${is}: ${text}`)
  const seen = await outside(box.host)
  log("   ", JSON.stringify(seen))
  check(seen["/.well-known/agentbox"] === 200 && seen.leads?.includes(`#server=${box.host}`), "the two ways")
  for (const [path, status] of Object.entries(seen)) if (!["/", "/.well-known/agentbox", "leads"].includes(path)) check(status === 404, `${path}: ${status}`)
})
await step("A14 Cloudflare Tunnel: another name in the request reaches nothing", () => {
  const seen = otherName(`https://${box.host}`)
  check(shut(seen), JSON.stringify(seen))
  return JSON.stringify(seen)
})
let page
await step("A3 signing in from outside with address, mail and password (computer)", async () => {
  let took
  ;[page, took] = await signInFrom(box.host, "outside")
  await page.shot("22-outside")
  return `${took} ms to the board`
})
await step("A3 the same on a phone", async () => {
  const [phone, took] = await signInFrom(box.host, "outside phone", { phone: true })
  await phone.context().close()
  return `${took} ms to the board`
})
await step("A3 the domain itself leads to the app with the server entered", async () => {
  const fresh = await device("domain")
  await fresh.goto(`https://${box.host}/`)
  await fresh.id("signin-server").getByText("Werkstatt").waitFor({ timeout: 30_000 }).catch(async (e) => { await fresh.shot("23-fail"); throw e })
  await fresh.context().close()
})
await step("A7 signed out and in again: the same person and no second device", async () => {
  const devices = async () => (await owner.call("devices/list")).map((d) => `${d.name} ${d.person?.name}`).sort()
  const before = await devices()
  await settings(page, "accounts").catch(() => {})
  await page.shot("24-accounts")
  await page.id("account-remove").click()
  await page.waitForURL(/signin/, { timeout: 30_000 })
  await page.shot("25-signed-out")
  const between = await devices()
  const [again] = await signInFrom(box.host, "outside", {}, page)
  await settings(again, "profile")
  const head = await again.id("profile-head").innerText()
  const after = await devices()
  log("    before", before.join(" | "), "/ signed out", between.join(" | "), "/ again", after.join(" | "))
  check(head.includes("Max") && after.length === before.length, head)
})
box.stop()

await step("A8 Caddy, as the guide in the app says", async () => {
  const front = await tunnel("http://127.0.0.1:9080")
  try {
    await known(front.host)
    await ask(front.host)
    const seen = {}
    await max.id("guide-caddy").click()
    seen.app = await max.id("guide-config").innerText()
    await max.id("guide-nginx").click()
    const nginx = await max.id("guide-config").innerText()
    writeFileSync("/root/guide-caddy", seen.app)
    writeFileSync("/root/guide-nginx", nginx)
    // Cloudflare ends the certificate here, so the proxies listen without one; everything else is as copied.
    const caddy = seen.app.replace(front.host, `http://${front.host}:9080`)
    const setup = `http://${front.host}:9080 {\n  reverse_proxy ${targets.lan} {\n    transport http {\n      tls_insecure_skip_verify\n    }\n  }\n}\n`
    const nginxConf = `events {}\nhttp {\n${nginx.replace("listen 443 ssl;", "listen 9080;").replace(/\s*ssl_certificate.*;/g, "")}\n}\n`
    const setupNginx = `events {}\nhttp { server { listen 9080; location / {\nproxy_pass ${targets.lan};\nproxy_set_header Host $host;\n} } }\n`
    // The guides of agentbox 155 and agentbox-ui 268 write the name out. The setup page's Caddy needs the header, too.
    const named = (text) => text.replace("$host", front.host)
    const setupHeader = setup.replace(" {\n    transport", " {\n    header_up Host {hostport}\n    transport")
    for (const [name, text, start] of [["caddy of the setup with the header", setupHeader, "caddy"], ["nginx of the app with the name", named(nginxConf), "nginx"], ["nginx of the setup with the name", named(setupNginx), "nginx"], ["caddy of the app", caddy, "caddy"], ["caddy of the setup", setup, "caddy"], ["nginx of the app", nginxConf, "nginx"], ["nginx of the setup", setupNginx, "nginx"]]) {
      writeFileSync(`/root/front.${start}`, start === "caddy" ? `{\n  admin off\n}\n${text}` : text)
      const run = start === "caddy" ? spawn(sh("command -v caddy || ls /opt/agentbox/vendor/caddy*/caddy | head -1"), ["run", "--adapter", "caddyfile", "--config", "/root/front.caddy"], { stdio: "ignore", env: { ...process.env, HOME: "/tmp/front", XDG_CONFIG_HOME: "/tmp/front" } }) : spawn("nginx", ["-c", "/root/front.nginx", "-g", "daemon off;"], { stdio: "ignore" })
      await sleep(2500)
      const [is, said] = await ask(front.host)
      const open = await outside(front.host)
      log(`   ${name}: ${is} (${said.slice(0, 90)}) ${JSON.stringify(open)}`)
      const other = otherName("http://127.0.0.1:9080")
      log(`      another name: ${JSON.stringify(other)}`)
      run.kill()
      await sleep(1000)
      seen[name] = !shut(other) ? "all of the box is open for another name" : is
    }
    for (const name of Object.keys(seen).filter((k) => k !== "app")) check(seen[name] === "ok", `${name}: ${seen[name]}`)
  } finally { front.stop() }
})
await done()
