// After new.mjs: the sign-in service of docs/sign-in-service.md in front of this box, which nothing from outside reaches.
//   node service.mjs            makes the key and writes the .env of the guide to /root/signin.env
//   HOST=box.example.com node service.mjs    signs in there, once the service runs with it
import { writeFileSync } from "node:fs"
import {
  askDomain,
  BOX,
  check,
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

const { HOST } = process.env
const owner = await Session.signIn(process.env.LOGIN ?? "max@example.test")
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
if (!HOST)
  await step("A3 the key of the sign in service", async () => {
    await max.id("key-make").click()
    await max.id("key-copy").click()
    const env = await max.evaluate(() => navigator.clipboard.readText())
    writeFileSync("/root/signin.env", env, { mode: 0o600 })
    return env.replace(/(KEY|TOKEN)=.+/g, "$1=...").replace(/\n/g, " ")
  })
else {
  await step(
    "A3 A5 the box behind a router: the settings accept the domain of the service",
    async () => {
      const [is, text] = await askDomain(max)(HOST)
      check(is === "ok", `${is}: ${text}`)
      return text
    },
  )
  for (const [name, options] of [
    ["computer", {}],
    ["phone", { phone: true }],
  ])
    await step(`A3 signing in through the service (${name})`, async () => {
      const [page, took] = await signInFrom(HOST, `service ${name}`, options)
      await page.reload() // From now on without the service.
      await onBoard(page, 60_000)
      await page.context().close()
      return `${took} ms to the board`
    })
  await step("A3 the service passes on nothing else, also for another name", async () => {
    const seen = {}
    for (const path of [
      "/.well-known/agentbox",
      "/login/",
      "/hermes/",
      "/hermes/api/sessions",
      "/api/auth/me",
      "/setup/",
    ])
      seen[path] = sh(`curl -s -m 15 -o /dev/null -w '%{http_code}' https://${HOST}${path}`)
    log("   ", JSON.stringify(seen))
    for (const [path, code] of Object.entries(seen))
      check(path === "/.well-known/agentbox" ? code === "200" : code === "404", `${path}: ${code}`)
  })
  await step(
    "A3 the key removed: the service has no way in any more, signed in devices go on",
    async () => {
      await max.id("key-remove").click()
      await sleep(6000)
      const res = await fetch(`https://${HOST}/api/signin`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          login: "max@example.test",
          password: "x",
          device: { irohId: "a".repeat(64), name: "x", kind: "other" },
        }),
      })
      check(res.status >= 500, `${res.status} ${await res.text()}`)
      return `${res.status} ${await res.text()}`
    },
  )
}
await done()
