// A box of the release before people, updated while its people are using it. On a fresh box of that release:
//   OLD=<web app 0.35.0> NEW=<web app of this version> ARTIFACTS=<release of this version> node update.mjs
import { spawnSync } from "node:child_process"
import {
  BOX,
  check,
  device,
  done,
  lan,
  log,
  onBoard,
  PASSWORD,
  raw,
  Session,
  settings,
  sh,
  sleep,
  step,
  toBoard,
} from "./lib.mjs"

const { OLD, NEW, ARTIFACTS } = process.env
const AT = "https://people-app.test/"
const sql = (text) =>
  sh(
    `python3 -c 'import sqlite3,sys,json;db=sqlite3.connect("/var/lib/agentbox/state/agentbox.db",timeout=9);r=db.execute(sys.stdin.read()).fetchall();db.commit();print(json.dumps(r))' <<'SQL'\n${text}\nSQL`,
  )

const claim = await raw("/api/setup/claim", {
  otp: sh("agentbox otp").match(/#otp=([a-z-]+)/)[1],
  name: "Max",
  email: "max@example.test",
  password: PASSWORD,
  remember: true,
})
check(claim.ok, `claim: ${claim.status} ${await claim.clone().text()}`)
const owner = new Session(
  claim.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; "),
)
await owner.call("onboarding/save", { name: "Max", introSeen: true })
await owner.call("onboarding/complete")
sh(`bash ${import.meta.dirname}/ai.sh`)
await sleep(5000)
await owner.call("ai/probe")

const cards = async (who = owner) => {
  const res = await who.fetch("/hermes/api/sessions")
  const body = await res.json()
  return (body.sessions ?? body).map((s) => ({
    id: s.id,
    title: s.title,
    column: s.column,
    createdBy: s.createdBy,
  }))
}
for (const text of ["SAY Eins", "SAY Zwei", "SAY Drei"]) {
  const res = await owner.fetch("/hermes/api/sessions", { text })
  check(res.ok, `card: ${res.status} ${await res.clone().text()}`)
}
await sleep(6000)
const before = await cards()
log("cards before", JSON.stringify(before))

const page = await lan("max", { ignoreHTTPSErrors: true })
await page
  .context()
  .addCookies(
    owner.cookie
      .split("; ")
      .map((c) => ({ name: c.split("=")[0], value: c.split("=").slice(1).join("="), url: BOX })),
  )
await page.goto(`${BOX}/hermes/`)
await onBoard(page)

/** Pairs a device with app 0.35.0; `member`: a person of the Cloud team, as the control plane sends them. */
async function pair(name, member) {
  const { pwaLink } = await owner.call("devices/pairStart", { kind: "phone" })
  const known = sql("select id from devices")
  const phone = await device(name, { phone: true, site: OLD, at: AT })
  await phone.goto(AT + pwaLink.slice(pwaLink.indexOf("#")))
  await toBoard(phone, 60_000).catch(async (e) => {
    await phone.shot(`40-fail-${name}`)
    throw e
  })
  const [id] = JSON.parse(sql("select id from devices"))
    .map(([d]) => d)
    .filter((d) => !known.includes(d))
  sql(
    `update devices set name = '${name}'${member ? `, member = 'usr_${member}', member_name = '${member}'` : ""} where id = '${id}'`,
  )
  return phone
}
/** Devices of everybody: the list alone holds only one's own. */
const allDevices = async () =>
  (
    await Promise.all(
      (await owner.call("members/list")).map((p) => owner.call("devices/list", { person: p.id })),
    )
  ).flat()
const phones = {}
await step("the release before: three phones with app 0.35.0", async () => {
  for (const [name, member] of [["Handy Max"], ["Handy Dora"], ["Handy Cleo", "Cleo"]])
    phones[name] = await pair(name, member)
  await phones["Handy Max"].shot("40-old-app")
})
log("sessions before", sql("select login, expires_at from sessions"))

await step("K23 the update runs", () => {
  const run = spawnSync("sh", [`${ARTIFACTS}/install.sh`], {
    encoding: "utf8",
    env: {
      ...process.env,
      AGENTBOX_BASE_URL: `file://${ARTIFACTS}/rel`,
      AGENTBOX_VERSION: process.env.VERSION,
      AGENTBOX_ARTIFACTS: `${ARTIFACTS}/artifacts.local.json`,
      AGENTBOX_UP: "1",
    },
  })
  log(run.stdout.split("\n").slice(-12).join("\n"))
  check(run.status === 0, run.stderr.slice(-600))
  return sh("agentbox --version")
})
for (let i = 0; i < 60 && !(await raw("/hermes/healthz").catch(() => ({}))).ok; i++)
  await sleep(1000)
await sleep(3000)

await step("K23 the owner stays signed in, with mail address and all cards", async () => {
  const me = await owner.call("members/me")
  check(me.role === "owner" && me.email === "max@example.test", JSON.stringify(me))
  await page.reload()
  await onBoard(page)
  await page.shot("41-owner-after")
  const now = await cards()
  for (const c of before)
    check(
      now.some((n) => n.id === c.id),
      `missing ${c.title}`,
    )
  return JSON.stringify(now)
})
await step("K23 Cloud people are members, the owner's devices are the owner's", async () => {
  const people = await owner.call("members/list")
  const devices = await allDevices()
  log("   ", people.map((p) => `${p.name}: ${p.role} ${p.source}`).join(", "))
  log("   ", devices.map((d) => `${d.name}: ${d.person?.name} confirmed=${d.confirmed}`).join(", "))
  check(people.find((p) => p.name === "Cleo")?.role === "member", "Cleo")
  check(devices.find((d) => d.name === "Handy Cleo").person.name === "Cleo", "phone of Cleo")
  check(devices.find((d) => d.name === "Handy Dora").person.name === "Max", "phone of Dora")
})
const old = {}
const post = async (phone, text) => {
  const known = (await cards()).map((c) => c.id)
  await phone.goto(AT)
  await toBoard(phone, 60_000)
  await phone.goto(`${AT}new`)
  await sleep(3000) // The draft is loaded late and would replace what was typed before.
  await phone.locator("textarea").filter({ visible: true }).first().fill(text)
  await sleep(500)
  await phone
    .getByRole("button", { name: /Senden|Starten|Absenden/ })
    .filter({ visible: true })
    .last()
    .click()
  for (let i = 0; i < 40; i++) {
    const made = (await cards()).find((c) => !known.includes(c.id) && (c.createdBy || i > 30))
    if (made) return made
    await sleep(500)
  }
  throw new Error("no new card")
}
await step(
  "A19 R5 app 0.35.0 connects again without pairing and makes cards as the person of its device",
  async () => {
    const people = await owner.call("members/list")
    for (const [name, who] of [
      ["Handy Max", "Max"],
      ["Handy Cleo", "Cleo"],
    ]) {
      const card = await post(phones[name], `SAY von ${name}`)
      old[name] = people.find((p) => p.id === card.createdBy)?.name
      await phones[name].shot(`42-old-${who}`)
    }
    check(old["Handy Max"] === "Max" && old["Handy Cleo"] === "Cleo", JSON.stringify(old))
  },
)
await step("R5 the box uses the relay, and which", async () => {
  const relay = await owner.call("relay/get")
  return JSON.stringify(relay)
})

const invited = await owner.call("members/invite", { name: "Dora", role: "member", projects: null })
const code = new URLSearchParams(invited.lanLink.split("#")[1]).get("invite")
const joined = await raw("/api/join/redeem", {
  code,
  name: "Dora",
  login: "dora",
  password: PASSWORD,
})
check(joined.ok, `join: ${joined.status} ${await joined.clone().text()}`)
for (const phone of Object.values(phones)) phone.site = NEW
const asks = (phone, timeout = 20_000) =>
  phone
    .id("device-question")
    .waitFor({ timeout })
    .then(
      () => true,
      () => false,
    )
await step("A18 the new app asks once whose the device is; yes keeps it", async () => {
  const phone = phones["Handy Max"]
  await phone.goto(AT)
  await toBoard(phone, 60_000)
  check(await asks(phone), "no question")
  await phone.shot("43-question")
  await phone.id("device-question-yes").click()
  await phone.id("device-question").waitFor({ state: "hidden" })
  await phone.reload()
  await toBoard(phone, 60_000)
  check(!(await asks(phone, 6000)), "asks again")
})
await step('A18 "no" leads to the right person, and new cards are theirs', async () => {
  const phone = phones["Handy Dora"]
  await phone.goto(AT)
  await toBoard(phone, 60_000)
  check(await asks(phone), "no question")
  await phone.id("device-question-no").click()
  await phone.shot("44-other")
  await phone.id("signin-login").fill("dora")
  await phone.id("signin-password").fill(PASSWORD)
  await phone.id("signin-submit").click()
  await phone.id("device-question").waitFor({ state: "hidden" })
  await sleep(1500)
  await phone.shot("45-is-dora")
  const card = await post(phone, "SAY von Dora")
  const people = await owner.call("members/list")
  check(people.find((p) => p.id === card.createdBy)?.name === "Dora", JSON.stringify(card))
  const devices = await allDevices()
  log("   ", devices.map((d) => `${d.name}: ${d.person?.name} confirmed=${d.confirmed}`).join(", "))
  check(devices.length === 3 && !(await asks(phone, 6000)), "devices or asks again")
})
await step("A18 the phone of Cloud people is not asked", async () => {
  const phone = phones["Handy Cleo"]
  await phone.goto(AT)
  await toBoard(phone, 60_000)
  await settings(phone, "profile")
  await phone.shot("46-cleo")
  check(!(await asks(phone, 5000)), "asks")
  return (await phone.id("profile-head").innerText()).replace(/\s+/g, " ")
})
await done()
