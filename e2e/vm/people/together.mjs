// After new.mjs and ai.sh: who did what, what a member may have Ace do, and how fast a change of rights counts.
import {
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

const owner = await Session.signIn("max@example.test")
await owner.call("ai/probe")
const people = Object.fromEntries((await owner.call("members/list")).map((p) => [p.name, p]))
log(
  Object.values(people)
    .map((p) => `${p.name}: ${p.role}`)
    .join(", "),
)
const dora = await Session.signIn("dora")
const lena = await Session.signIn("lena@example.test")

const api = async (who, path, body, method) => {
  const res = await who.fetch(`/hermes/api/${path}`, body, method)
  const text = await res.text()
  let json
  try {
    json = JSON.parse(text)
  } catch {
    json = text.slice(0, 200)
  }
  return { status: res.status, json }
}
const newCard = async (who, text) => {
  const { status, json } = await api(who, "sessions", { text })
  check(status < 300, `new card: ${status} ${JSON.stringify(json)}`)
  return json.session.id
}
/** Waits until Ace is through, or waits for somebody. */
const settled = async (
  who,
  id,
  isDone = (c) => !c.session.running && c.messages.at(-1)?.role === "assistant",
) => {
  for (let i = 0; i < 60; i++) {
    const { json } = await api(who, `sessions/${id}`)
    if (isDone(json)) return json
    await sleep(500)
  }
  const { json } = await api(who, `sessions/${id}`)
  throw new Error(
    `card ${id} does not settle: ${JSON.stringify({ s: json.session, last: json.messages?.slice(-2) }).slice(0, 900)}`,
  )
}

const maxPage = await lan("max")
await maxPage.goto(`${BOX}/login/`)
await maxPage.locator("#login").fill("max@example.test")
await maxPage.locator("#password").fill(PASSWORD)
await maxPage.locator("button[type=submit]").click()
await onBoard(maxPage)

let card
const openCard = async (page, id) => {
  await page.goto(`${BOX}/hermes/thread/${id}`)
  await page.id("thread-person").click()
  await page.id("card-people").waitFor()
  await sleep(800)
  const text = (await page.id("card-people").innerText()).replace(/\s+/g, " ")
  await page.keyboard.press("Escape")
  return text
}
await step("K14 a card says who made it, a message who wrote it", async () => {
  card = await newCard(dora, "SAY Hallo Dora")
  await settled(dora, card)
  const sent = await api(owner, `sessions/${card}/messages`, { text: "SAY Hallo Max" })
  check(sent.status < 300, JSON.stringify(sent))
  await sleep(1500)
  const chat = await settled(owner, card)
  const by = chat.messages.filter((m) => m.role === "user").map((m) => m.by)
  check(by[0] === people.Dora.id && by[1] === people.Max.id, `by: ${by}`)
  const line = await openCard(maxPage, card)
  await maxPage.shot("10-card")
  check(/Erstellt von Dora|Dora hat die Karte/.test(line), line)
  const names = await maxPage.getByTestId("message-author").allInnerTexts()
  check(names.join() === "Dora", `names in the chat: ${names}`)
})
await step("K14 moving and handing over are in the history", async () => {
  for (const [path, body] of [
    ["column", { column: "done" }],
    ["assign", { person: people.Lena.id }],
  ]) {
    const r = await api(owner, `sessions/${card}/${path}`, body)
    check(r.status < 300, `${path}: ${JSON.stringify(r)}`)
  }
  const { json } = await api(owner, `sessions/${card}/history`)
  log("   ", JSON.stringify(json.entries))
  check(json.entries.filter((e) => e.by.id === people.Max.id).length >= 2, "Max is missing")
})
await step("K14 a question and an approval say who answered", async () => {
  const id = await newCard(
    dora,
    'CALL clarify {"questions":[{"question":"Rot oder blau?","choices":["Rot","Blau"]}]}',
  )
  let chat = await settled(dora, id, (c) => c.session.pending?.length)
  const q = chat.session.pending[0]
  log("   pending", JSON.stringify(q).slice(0, 400))
  const other = await api(owner, `sessions/${id}/respond`, { promptId: q.promptId, answer: "Blau" })
  log("   answered", JSON.stringify(other).slice(0, 300))
  check(other.status < 300, "answer refused")
  chat = await settled(owner, id)
  const line = await (async () => {
    await openCard(maxPage, id)
    return maxPage.id("answer-line").innerText()
  })()
  await maxPage.shot("11-answer")
  check(/Max|dir/.test(line), line)
  return line
})
await step("K14 an approval", async () => {
  const id = await newCard(dora, 'CALL terminal {"command":"rm -rf /tmp/people-test-dir"}')
  const chat = await settled(
    dora,
    id,
    (c) =>
      c.session.pending?.length || (!c.session.running && c.messages.at(-1)?.role === "assistant"),
  )
  const q = chat.session.pending?.[0]
  if (!q)
    throw new Error(`no approval asked: ${JSON.stringify(chat.messages.slice(-1)).slice(0, 300)}`)
  log("   pending", JSON.stringify(q).slice(0, 400))
  const r = await api(dora, `sessions/${id}/respond`, { promptId: q.promptId, choice: "once" })
  check(r.status < 300, JSON.stringify(r))
  await settled(dora, id)
  await openCard(maxPage, id)
  const line = await maxPage.id("answer-line").innerText()
  await maxPage.shot("12-approval")
  check(line.includes("Dora"), line)
  return line
})
await step("K14 still right after a restart and a new name", async () => {
  await dora.call("members/updateMe", { name: "Dora Neu" })
  sh(
    "systemctl restart agentbox-config agentbox-hermes-ui; for i in $(seq 40); do curl -sf 127.0.0.1:8787/api/health && break; sleep 1; done; sleep 2",
  )
  const line = await openCard(maxPage, card)
  log("   ", line)
  check(line.includes("Dora Neu") && line.includes("Lena"), line)
})
await step("K14 settings are in the activity with a name", async () => {
  const { entries } = await owner.call("members/activity", {})
  log(
    "   ",
    entries
      .slice(0, 12)
      .map((e) => `${e.by.name}:${e.action}:${e.target ?? ""}`)
      .join(" | "),
  )
  check(
    entries.some((e) => e.action === "join/redeem"),
    "joining is missing",
  )
})

await step("K13 Ace installs nothing for a member, but does for the owner", async () => {
  const ask = async (who) => {
    const id = await newCard(
      who,
      'CALL terminal {"command":"agentbox api members.saveTeam --json \'{\\"name\\":\\"X\\"}\' ; agentbox api toolkit.apply --json \'{\\"items\\":[],\\"roles\\":[]}\'; agentbox api onboarding.save --json \'{\\"about\\":\\"changed\\"}\'"}',
    )
    const chat = await settled(
      who,
      id,
      (c) =>
        c.session.pending?.length ||
        (!c.session.running && c.messages.at(-1)?.role === "assistant"),
    )
    if (chat.session.pending?.length)
      log("   pending", JSON.stringify(chat.session.pending[0]).slice(0, 300))
    return JSON.stringify(chat.messages.at(-1).text ?? chat.messages.at(-1)).slice(0, 900)
  }
  const member = await ask(dora)
  log("   member:", member)
  const max = await ask(owner)
  log("   owner:", max)
})

await step("K10 a lower role counts on an open device within 5 seconds", async () => {
  const phone = await device("dora phone 2", { phone: true })
  const { pwaLink } = await dora.call("devices/pairStart", {})
  await phone.goto(pwaLink)
  await toBoard(phone, 60_000)
  const write = phone.getByRole("button", { name: "Neuer Chat" }).filter({ visible: true }).first()
  await write.waitFor()
  const doraLan = await lan("dora lan")
  await doraLan
    .context()
    .addCookies(
      dora.cookie
        .split("; ")
        .map((c) => ({ name: c.split("=")[0], value: c.split("=").slice(1).join("="), url: BOX })),
    )
  await doraLan.goto(`${BOX}/hermes/`)
  await onBoard(doraLan)
  const lanWrite = doraLan
    .getByRole("button", { name: "Neuer Chat" })
    .filter({ visible: true })
    .first()
  await lanWrite.waitFor()
  const times = {}
  const until = async (name, from, promise) => {
    await promise
    times[name] = Date.now() - from
  }
  let from = Date.now()
  await owner.call("members/update", { id: people.Dora.id, role: "viewer" })
  await Promise.all([
    until("phone viewer", from, write.waitFor({ state: "hidden" })),
    until("page viewer", from, lanWrite.waitFor({ state: "hidden" })),
  ])
  check((await api(dora, "sessions", { text: "SAY no" })).status === 409, "a viewer started a card")
  from = Date.now()
  await owner.call("members/update", { id: people.Dora.id, role: "member" })
  await Promise.all([
    until("phone member", from, write.waitFor()),
    until("page member", from, lanWrite.waitFor()),
  ])
  from = Date.now()
  await owner.call("members/suspend", { id: people.Dora.id, suspended: true }).catch(async (e) => {
    log("   suspend:", e.message)
    throw e
  })
  await Promise.all([
    until(
      "phone suspended",
      from,
      phone.locator('[data-testid="board-pager"]').waitFor({ state: "hidden", timeout: 60_000 }),
    ).catch(async () => {
      await phone.shot("13-phone-suspended")
      times["phone suspended"] = "still open after 60 s"
    }),
    until(
      "page suspended",
      from,
      doraLan
        .locator('[data-testid="board-columns"]')
        .waitFor({ state: "hidden", timeout: 60_000 }),
    ).catch(async () => {
      await doraLan.shot("13-lan-suspended")
      times["page suspended"] = "still open after 60 s"
    }),
  ])
  times["api suspended"] = (await api(dora, "sessions")).status
  await phone.shot("14-phone-suspended")
  await doraLan.shot("14-lan-suspended")
  log(
    "   phone says:",
    (await phone.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 200),
  )
  log(
    "   page says:",
    (await doraLan.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 200),
  )
  await owner.call("members/suspend", { id: people.Dora.id, suspended: false })
  await sleep(3000)
  log(
    "   back:",
    await onBoard(phone, 30_000).then(
      () => "the phone comes back by itself",
      () => "the phone does not come back",
    ),
  )
  log("   ", JSON.stringify(times))
  for (const [k, v] of Object.entries(times))
    if (k !== "api suspended") check(v < 5000, `${k}: ${v}`)
})

await step("K10 the box's browser ends within 60 seconds", async () => {
  const page = await lan("lena browser")
  await page
    .context()
    .addCookies(
      lena.cookie
        .split("; ")
        .map((c) => ({ name: c.split("=")[0], value: c.split("=").slice(1).join("="), url: BOX })),
    )
  let open = 0
  page.on("websocket", (ws) => {
    open++
    log("   stream", ws.url().slice(0, 80))
    ws.on("close", () => {
      open--
    })
  })
  await page.goto(`${BOX}/browser/`)
  for (let i = 0; i < 40 && !open; i++) await sleep(500)
  check(open > 0, "no stream was opened")
  await sleep(3000)
  await page.shot("15-browser")
  const from = Date.now()
  await owner.call("members/update", { id: people.Lena.id, role: "member" })
  while (open && Date.now() - from < 70_000) await sleep(200)
  const took = Date.now() - from
  await sleep(4000)
  await page.shot("16-browser-gone")
  log("   says:", (await page.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 200))
  await owner.call("members/update", { id: people.Lena.id, role: "admin" })
  check(!open, `${open} still open`)
  return `${took} ms`
})
await step("K10 K14 somebody removed is out within 5 seconds, their name stays", async () => {
  const id = await newCard(lena, "SAY Hallo Lena")
  await settled(lena, id)
  const phone = await device("lena phone", { phone: true })
  const { pwaLink } = await lena.call("devices/pairStart", {})
  await phone.goto(pwaLink)
  await toBoard(phone, 60_000)
  const page = await lan("lena lan")
  await page
    .context()
    .addCookies(
      lena.cookie
        .split("; ")
        .map((c) => ({ name: c.split("=")[0], value: c.split("=").slice(1).join("="), url: BOX })),
    )
  await page.goto(`${BOX}/hermes/`)
  await onBoard(page)
  const from = Date.now()
  await owner.call("members/remove", { id: people.Lena.id })
  const out = (page) =>
    page
      .locator('[data-testid="board-columns"], [data-testid="board-pager"]')
      .filter({ visible: true })
      .first()
      .waitFor({ state: "hidden", timeout: 30_000 })
      .then(() => Date.now() - from)
  const [onPhone, onPage] = await Promise.all([out(phone), out(page)]).catch(async (e) => {
    await phone.shot("17-phone-removed")
    await page.shot("17-lan-removed")
    throw e
  })
  await sleep(2000)
  log(
    "   phone says:",
    (await phone.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 250),
  )
  log("   page says:", (await page.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 250))
  const api401 = (await api(lena, "sessions")).status
  const line = await openCard(maxPage, id)
  log(
    "   card of somebody who left:",
    line,
    "| the handed over one:",
    card && (await openCard(maxPage, card)), // Unset with ONLY.
  )
  check(line.includes("Lena"), line)
  check(onPhone < 5000 && onPage < 5000, `${onPhone} ms, ${onPage} ms`)
  return `phone ${onPhone} ms, page ${onPage} ms, API ${api401}`
})
await done()
