// After new.mjs: the public relay without any input, then one of the owner's in the settings.
//   RELAY=https://relay.example.com RELAY_KEY=... node relay.mjs
import {
  APP,
  BOX,
  check,
  device,
  done,
  lan,
  log,
  onBoard,
  Session,
  settings,
  sleep,
  step,
  toBoard,
} from "./lib.mjs"

const { RELAY, RELAY_KEY } = process.env
const owner = await Session.signIn(process.env.LOGIN ?? "max@example.test")
await owner.call("relay/save", { relay: null }) // Whatever was there before.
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
await max.id("relay-group").waitFor()

const note = async (press) => {
  await max.id(press).click()
  await max.id("relay-note").filter({ hasNotText: "Prüfe …" }).waitFor({ timeout: 40_000 })
  return max.id("relay-note").innerText()
}
const link = async () => {
  await settings(max, "devices")
  await max.id("devices-pair").click()
  await max.id("pair-copy-link").click()
  const text = await max.evaluate(() => navigator.clipboard.readText())
  await max.keyboard.press("Escape")
  await settings(max, "signin")
  return text
}
const newDevice = async (name) => {
  const page = await device(name)
  await page.goto(await link())
  await toBoard(page, 60_000).catch(async (e) => {
    await page.shot(`50-fail-${name}`)
    throw e
  })
  return page
}
const connected = async (url) => {
  for (let i = 0; i < 40; i++) {
    const s = await owner.call("relay/settings")
    if (s.url === url && s.state === "connected") return s
    await sleep(1500)
  }
  throw new Error(JSON.stringify(await owner.call("relay/settings")))
}
let first
await step("R7 without any input the public relay is used", async () => {
  const said = await max.id("relay-status").innerText()
  first = await newDevice("public")
  const info = await owner.call("relay/get")
  check(
    said.includes("Öffentliches Relay") &&
      info.source === "public" &&
      !(await link()).includes("relay="),
    said,
  )
  return said.replace(/\s+/g, " ")
})
await step("R8 a wrong address and a wrong key are found before saving", async () => {
  await max.id("relay-edit").click()
  const said = {}
  for (const [name, url, key, button, want] of [
    ["no relay", "https://example.com", "", "relay-check", /antwortet kein Relay/],
    ["no name", "https://relay.people-test.example.org", "", "relay-save", /antwortet kein Relay/],
    ["no address", "relay", "", "relay-save", /Adresse|address/],
    ["wrong key", RELAY, "wrong", "relay-save", /lässt deine Agentbox aber nicht hinein/],
    ["no key", RELAY, "", "relay-check", /lässt deine Agentbox aber nicht hinein/],
  ]) {
    await max.id("relay-url").fill(url)
    await max.id("relay-token").fill(key)
    said[name] = await note(button)
    log("   ", name, said[name])
    if (name === "wrong key") await max.shot("51-relay-wrong")
    check(want.test(said[name]), `${name}: ${said[name]}`)
  }
  check((await owner.call("relay/settings")).url === null, "saved")
})
await step("R8 an own relay with its key", async () => {
  await max.id("relay-url").fill(RELAY)
  await max.id("relay-token").fill(RELAY_KEY)
  await max.id("relay-save").click()
  await max.id("relay-form").waitFor({ state: "hidden", timeout: 40_000 })
  await connected(RELAY)
  await sleep(1000)
  await max.shot("52-relay-own")
  const made = await link()
  check(made.includes(encodeURIComponent(RELAY)), "link without the relay")
  const second = await newDevice("own")
  await second.context().close()
  return (await max.id("relay-status").innerText()).replace(/\s+/g, " ")
})
await step("R8 a device from before: what the page promises (pair it once more)", async () => {
  await first.goto(APP)
  const inside = await toBoard(first, 40_000).then(
    () => true,
    () => false,
  )
  await first.shot("53-before-device")
  return inside
    ? "still connects"
    : `does not connect: ${(await first.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 200)}`
})
await step("R8 one click leads back to the public relay, devices need no new pairing", async () => {
  await max.reload()
  await settings(max, "signin")
  await max.id("relay-edit").click()
  await max.id("relay-reset").click()
  await max.id("relay-form").waitFor({ state: "hidden", timeout: 40_000 })
  await sleep(8000)
  const info = await owner.call("relay/get")
  check(info.source === "public", JSON.stringify(info))
  await first.goto(APP)
  await toBoard(first, 60_000)
})
await done()
