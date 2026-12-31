// A fresh box: its owner, inviting, joining (phone, computer, own network), links that no longer work, QR codes.
import {
  APP,
  BOX,
  check,
  device,
  done,
  lan,
  log,
  onBoard,
  PASSWORD,
  Session,
  settings,
  sh,
  sleep,
  step,
  toBoard,
} from "./lib.mjs"

const max = await lan("max")
let owner
await step("K26 claiming signs the owner in", async () => {
  const otp = sh("agentbox otp").match(/#otp=([a-z-]+)/)[1]
  await max.goto(`${BOX}/setup/#otp=${otp}`)
  await max.locator("#name").fill("Max")
  await max.locator("#login").fill("max@example.test")
  await max.locator("#password").fill(PASSWORD)
  await max.shot("1-claim")
  await max.locator("button[type=submit]").click()
  await max.waitForURL(/\/away\//)
  await max.shot("2-away")
  owner = await Session.of(max)
  const me = await owner.call("members/me")
  check(me.role === "owner" && me.email === "max@example.test", JSON.stringify(me))
})
await owner.call("onboarding/save", { name: "Max", introSeen: true })
await owner.call("onboarding/complete")
await owner.call("members/saveTeam", { name: "Werkstatt" })

await step("K26 the owner signs in in another browser", async () => {
  const other = await lan("max2")
  await other.goto(`${BOX}/login/`)
  await other.locator("#login").fill("max@example.test")
  await other.locator("#password").fill(PASSWORD)
  await other.locator("button[type=submit]").click()
  await onBoard(other)
  await other.context().close()
})

const invite = async (name, role) => {
  await settings(max, "members")
  await max.id("invite-open").click()
  await max.id("invite-name").fill(name)
  await max.id(`role-choice-${role}`).click()
  await max.id("invite-create").click()
  await max.id("invite-qr").waitFor()
  await max.id("invite-copy").click()
  const link = await max.evaluate(() => navigator.clipboard.readText())
  await max.id("invite-copy-lan").click()
  const lanLink = await max.evaluate(() => navigator.clipboard.readText())
  return { link, lanLink }
}
let dora
await step("K1 inviting takes less than a minute, without a mail server", async () => {
  await max.goto(`${BOX}/hermes/`)
  await onBoard(max)
  const from = Date.now()
  dora = await invite("Dora", "member")
  await max.shot("3-invited")
  check(dora.link.startsWith(APP), dora.link)
  check(Date.now() - from < 60_000, "slow")
  await max.keyboard.press("Escape")
})

const join = async (page, link, login) => {
  await page.goto(link)
  await page.id("join-login").waitFor({ timeout: 60_000 })
  await page.id("join-login").fill(login)
  await page.id("join-password").fill(PASSWORD)
  await page.id("join-submit").click()
}
const phone = await device("dora phone", { phone: true })
await step("K2 joining on a phone with the QR code, over the public relay", async () => {
  await join(phone, dora.link, "dora")
  await toBoard(phone, 60_000).catch(async (e) => {
    await phone.shot("4-fail")
    throw e
  })
  await phone.shot("4-phone-board")
})
const tom = await device("tom")
await step("K2 joining on a computer with the link", async () => {
  const { link } = await invite("Tom", "viewer")
  await max.keyboard.press("Escape")
  await join(tom, link, "tom@example.test")
  await tom
    .locator('[data-testid^="onboarding-"]')
    .filter({ visible: true })
    .first()
    .waitFor({ timeout: 60_000 })
  const pages = []
  for (let i = 0; i < 7 && (await tom.locator('[data-testid^="onboarding-"]').count()); i++) {
    await sleep(2500)
    pages.push(
      await tom.locator('[data-testid^="onboarding-"]').first().getAttribute("data-testid"),
    )
    await tom.id("onb-next").click()
  }
  await sleep(3000)
  await tom.shot("5-viewer-after-intro")
  log("    introduction of somebody who only watches:", pages.join(", "))
  await tom.goto(APP)
  await toBoard(tom, 60_000).catch(async (e) => {
    await tom.shot("5-fail")
    throw e
  })
})
await step("K3 joining in the own network, then signing in there", async () => {
  const { lanLink } = await invite("Lena", "admin")
  await max.keyboard.press("Escape")
  check(/^https:\/\/192\.168\.\d+\.\d+:8443\/join\/#invite=/.test(lanLink), lanLink)
  const lena = await lan("lena")
  await lena.goto(lanLink)
  await lena.locator("#login").fill("lena@example.test")
  await lena.locator("#password").fill(PASSWORD)
  await lena.shot("6-lan-join")
  await lena.locator("button[type=submit]").click()
  await onBoard(lena)
  await lena.context().clearCookies()
  await lena.goto(`${new URL(lanLink).origin}/login/`)
  await lena.locator("#login").fill("lena@example.test")
  await lena.locator("#password").fill(PASSWORD)
  await lena.locator("button[type=submit]").click()
  await onBoard(lena)
  await lena.context().close()
})

const gone = async (link, name) => {
  const page = link.startsWith(APP) ? await device(name) : await lan(name)
  await page.goto(link)
  const text = link.startsWith(APP) ? page.id("join-gone") : page.locator("h1")
  await text.waitFor({ timeout: 60_000 }).catch(() => {})
  await sleep(1500)
  await page.shot(`gone-${name}`)
  const said = (await page.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 220)
  await page.context().close()
  return said
}
await step("K4 a link that was used, withdrawn, renewed or is too old", async () => {
  const withdrawn = await owner.call("members/invite", {
    name: "W",
    role: "viewer",
    projects: null,
  })
  await owner.call("members/inviteRevoke", { id: withdrawn.invite.id })
  const renewed = await owner.call("members/invite", { name: "R", role: "viewer", projects: null })
  await owner.call("members/inviteRenew", { id: renewed.invite.id })
  const old = await owner.call("members/invite", { name: "O", role: "viewer", projects: null })
  sh(`python3 - <<'PY'
import sqlite3
db = sqlite3.connect("/var/lib/agentbox/state/agentbox.db")
db.execute("update invites set expires_at = 1000 where id = '${old.invite.id}'")
db.execute("update join_links set expires_at = 1000 where target = '${old.invite.id}'")
db.commit()
PY`)
  const said = {}
  for (const [name, link] of Object.entries({ used: dora, withdrawn, renewed, old })) {
    said[`${name} lan`] = await gone(link.lanLink, `${name}-lan`)
    said[`${name} app`] = await gone(link.link, `${name}-app`)
  }
  for (const [k, v] of Object.entries(said)) log(`   ${k}: ${v}`)
})

const pairFrom = async (page) => {
  await settings(page, "devices")
  await page.id("devices-pair").click()
  await page.id("pair-as").waitFor()
  await page.id("pair-copy-link").click()
  return [
    await page.evaluate(() => navigator.clipboard.readText()),
    await page.id("pair-as").innerText(),
  ]
}
for (const [who, page] of [
  ["Max", max],
  ["Dora", phone],
])
  await step(`K28 A5 the QR code of ${who} signs the new device in as ${who}`, async () => {
    const [link, note] = await pairFrom(page)
    await page.shot(`7-pair-${who}`)
    const fresh = await device(`${who} new`)
    await fresh.goto(link)
    await fresh
      .getByText(`Angemeldet als ${who}`)
      .first()
      .waitFor({ timeout: 45_000 })
      .catch(async (e) => {
        await fresh.shot(`7-fail-${who}`)
        throw e
      })
    await toBoard(fresh)
    await settings(fresh, "profile")
    const head = await fresh.id("profile-head").innerText()
    check(head.includes(who), head)
    await fresh.context().close()
    return note.replace(/\s+/g, " ")
  })
await done()
