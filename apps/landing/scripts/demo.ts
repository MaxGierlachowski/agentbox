// Puts the app's demo mode at agentbox.mxgi.io/app/demo/: the web build of the agentbox-ui release that
// boxes get (same pin and checksum), as static files. Made-up data, no account, no backend.
import { createHash } from "node:crypto"
import { cp, mkdir, rm } from "node:fs/promises"
import { join } from "node:path"
import { $ } from "bun"
import artifacts from "../../agentbox/src/host/artifacts.json"
import { DEMO_URL, SIGNUP_URL } from "../src/lib/site"

const BASE = "/app"
const pin = artifacts.find((a) => a.name === "hermes-ui")
if (!pin) throw new Error("agentbox-ui is not pinned")

const cache = join(import.meta.dir, "../node_modules/.cache/demo", pin.version)
const tarball = join(cache, "agentbox-ui.tgz")
if (!(await Bun.file(tarball).exists())) {
  const res = await fetch(pin.url)
  if (!res.ok) throw new Error(`${pin.url}: ${res.status}`)
  await Bun.write(tarball, res)
}
const sha256 = createHash("sha256")
  .update(await Bun.file(tarball).bytes())
  .digest("hex")
if (sha256 !== pin.sha256) {
  await rm(tarball)
  throw new Error(`${pin.url}: checksum does not match`)
}
await $`tar xzf ${tarball} -C ${cache}`

const release = join(cache, pin.dir)
const page = await import(join(release, "server/src/page.mjs"))
const dist = join(import.meta.dir, "../dist", BASE)
await rm(dist, { recursive: true, force: true })
await cp(join(release, "app/dist-web"), dist, { recursive: true })
// No offline copy and no install prompt for a demo.
await rm(join(dist, "sw.js"), { force: true })
await rm(join(dist, "manifest.webmanifest"), { force: true })
for await (const file of new Bun.Glob("_expo/static/js/**/*.js").scan(dist)) {
  const path = join(dist, file)
  await Bun.write(path, page.withBasePath(await Bun.file(path).text(), BASE))
}
const index = join(dist, "index.html")
const bar = await Bun.file(join(import.meta.dir, "demo-bar.html")).text()
const html = page
  .renderIndex(await Bun.file(index).text(), { basePath: BASE })
  .replace(/\s*<meta name="agentbox-ui-config"[^>]*>/, "")
  .replace(/\s*<link rel="manifest"[^>]*>/, "")
  .replace("<body>", `<body>\n${bar.replace("__SIGNUP_URL__", SIGNUP_URL)}`)
await mkdir(join(dist, "demo"), { recursive: true })
await Bun.write(join(dist, "demo/index.html"), html)
// The demo itself continues at /app/; a reload there starts it again.
await Bun.write(
  index,
  `<!doctype html><title>Agentbox demo</title><meta http-equiv="refresh" content="0;url=${DEMO_URL}">`,
)
console.log(`dist${BASE}/demo (agentbox-ui ${pin.version})`)
