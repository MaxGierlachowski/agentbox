// After new.mjs and ai.sh: real push messages through Google's service, to two people in two browsers.
import { mkdtempSync } from "node:fs"
import { check, done, log, onBoard, profile, Session, settings, sleep, step } from "./lib.mjs"

const HERE = "http://127.0.0.1:8080" // A worker needs a safe address, and this one is.
const people = {}
for (const [name, login] of [
  ["Max", "max@example.test"],
  ["Dora", "dora"],
]) {
  const session = await Session.signIn(login)
  const page = await profile(name, mkdtempSync("/tmp/push-"), HERE)
  await page
    .context()
    .addCookies(
      session.cookie
        .split("; ")
        .map((c) => ({ name: c.split("=")[0], value: c.split("=").slice(1).join("="), url: HERE })),
    )
  await page.goto(`${HERE}/hermes/`)
  await onBoard(page)
  people[name] = { session, page }
}
const got = async ({ page }) => {
  await page.goto(`${HERE}/hermes/manifest.webmanifest`)
  return page.evaluate(async () => {
    const all = []
    for (const r of await navigator.serviceWorker.getRegistrations())
      for (const n of await r.getNotifications()) {
        all.push(`${n.title}: ${n.body}`)
        n.close()
      }
    return all
  })
}
await step("K16 both turn notifications on", async () => {
  for (const { page } of Object.values(people)) {
    await settings(page, "notifications")
    // A new Chrome needs a while until Google knows it.
    for (let i = 0; i < 8 && !(await page.getByText("Push ist aktiv").isVisible()); i++) {
      await page.id("setting-push").click()
      await sleep(8000)
    }
    check(await page.getByText("Push ist aktiv").isVisible(), "push does not turn on")
    // The owner hears about every card until they choose their own.
    if (page === people.Max.page) await page.id("setting-notify").getByText("Meine Karten").click()
    await page.shot("60-push")
    await page
      .id("setting-test-notification")
      .click()
      .catch(() => log("    no test button"))
    await sleep(1500)
    log(
      "    says",
      (await page.getByTestId("settings-section-notifications").innerText())
        .replace(/\s+/g, " ")
        .slice(0, 300),
    )
  }
  await sleep(4000)
  for (const [name, p] of Object.entries(people)) log(`    ${name}`, JSON.stringify(await got(p)))
})
for (const [who, other] of [
  ["Dora", "Max"],
  ["Max", "Dora"],
])
  await step(`K16 a card of ${who} notifies ${who} and not ${other}`, async () => {
    const text = `Fertig fuer ${who}`
    const res = await people[who].session.fetch("/hermes/api/sessions", { text: `SAY ${text}` })
    check(res.ok, `${res.status}`)
    const seen = { [who]: [], [other]: [] }
    for (let i = 0; i < 12; i++) {
      await sleep(2000)
      for (const name of [who, other]) seen[name].push(...(await got(people[name])))
      if (seen[who].length && i > 5) break
    }
    check(seen[who].length && !seen[other].length, JSON.stringify(seen))
    return JSON.stringify(seen)
  })
for (const { page } of Object.values(people)) await page.context().close()
await done()
