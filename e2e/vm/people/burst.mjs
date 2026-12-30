// After new.mjs: many changes of who may in, in a few seconds, must not lock out whoever comes next.
import { check, device, done, log, PASSWORD, Session, sh, sleep, step, toBoard } from "./lib.mjs"

const owner = await Session.signIn(process.env.LOGIN ?? "max@example.test")
const state = () => sh("systemctl is-active agentbox-iroh-reload.path || true")
await step("30 changes in a few seconds leave the gateway watching", async () => {
  const from = Date.now()
  for (let i = 0; i < 15; i++) {
    const { invite } = await owner.call("members/invite", {
      name: `Burst ${i}`,
      role: "viewer",
      projects: null,
    })
    await sleep(200)
    await owner.call("members/inviteRevoke", { id: invite.id })
    await sleep(200)
  }
  await sleep(1500)
  const now = state()
  check(now === "active", `after ${Date.now() - from} ms: ${now}`)
  return `${Date.now() - from} ms`
})
await step("whoever is invited afterwards gets in", async () => {
  const login = `burst${Date.now() % 10_000}`
  const { link } = await owner.call("members/invite", {
    name: "Burst",
    role: "viewer",
    projects: null,
  })
  const page = await device(login)
  await page.goto(link)
  await page
    .id("join-login")
    .waitFor({ timeout: 25_000 })
    .catch(async () => {
      throw new Error((await page.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 200))
    })
  await page.id("join-login").fill(login)
  await page.id("join-password").fill(PASSWORD)
  await page.id("join-submit").click()
  await toBoard(page)
  const person = (await owner.call("members/list")).find((p) => p.name === "Burst")
  await owner.call("members/remove", { id: person.id })
})
log("path unit:", state())
await done()
