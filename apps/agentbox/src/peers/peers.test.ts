import { afterEach, beforeEach, expect, spyOn, test } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  BOX_INVITE_KEY_PATHS,
  BOX_KEY_PATHS,
  type BoxNews,
  type Connected,
  MAX_BOXES,
  type PeerMessage,
  readBoxLink,
} from "@workspace/contract"
import { openDb, schema } from "@workspace/infra/db"
import { loadConfig, paths } from "../config"
import { irohIdOf, newKey } from "../members/links"
import type { PersonRow } from "../members/people"
import { PROXY, testBox } from "../members/test-box"
import type { Answer, Dial } from "./line"
import { commitTo, sixDigits } from "./service"

let dir: string
const running: { peers: { stop: () => void } }[] = []
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "agentbox-peers-"))
})
afterEach(async () => {
  for (const box of running.splice(0)) box.peers.stop()
  await rm(dir, { recursive: true, force: true })
})

type Box = Awaited<ReturnType<typeof newBox>>
const until = async (isDone: () => unknown) => {
  for (let i = 0; i < 400; i++) {
    if (await isDone()) return
    await Bun.sleep(5)
  }
  throw new Error("it never happened")
}

/** The boxes there are, by address, each behind a gateway like the real one. */
const net = new Map<string, Box>()

async function newBox(name: string, endpointId: string, boxes = true) {
  const home = join(dir, name)
  const places = { dataDir: home, etcDir: home, runtimeDir: home, home }
  const config = { ...loadConfig("production", places), boxes }
  await Bun.write(paths(config).irohEndpointId, `${endpointId}\n`)
  const box = testBox(openDb(":memory:"), config)
  const { people } = box.auth
  const add = (person: string, role: string) =>
    people.add({ name: person, role, username: person.toLowerCase(), passwordHash: "x" }).id
  const owner = people.person(people.get(add(`Owner ${name}`, "owner")) as PersonRow)
  await box.members.saveTeam(owner, name)
  const fetch = (path: string, headers: Record<string, string>, body?: unknown) =>
    box.app.fetch(
      new Request(`http://127.0.0.1:7777${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { host: "127.0.0.1:7777", "content-type": "application/json", ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    )
  /** As the gateway and Caddy hand it over. */
  const overIroh = (key: string, path: string, body: unknown = {}) =>
    fetch(
      path,
      {
        ...{ "x-agentbox-proxy-secret": PROXY, "x-agentbox-via": "iroh" },
        "x-iroh-remote-id": key,
      },
      body,
    )
  const state = {
    isOff: false,
    loseAnswer: false,
    loseOnce: [] as string[],
    says: null as Answer | null,
  }
  const got: PeerMessage[] = []
  box.outside.ui = (news: BoxNews) => {
    if (!("messages" in news)) return {}
    got.push(...news.messages)
    return { results: news.messages.map(({ id }) => ({ id, result: "ok" })) }
  }
  const all = { ...box, name, endpointId, owner, add, fetch, overIroh, state, got, config }
  const dial: Dial = async ({ endpointId: to, key }) => {
    const other = net.get(to)
    const id = irohIdOf(key) as string
    const mayIn = () => other && !other.state.isOff && other.devices.allowedIds().ids.includes(id)
    if (!mayIn()) throw new Error("no answer")
    return {
      post: async (path, body) => {
        if (!other || !mayIn()) throw new Error("no answer")
        if (other.state.says) return other.state.says
        const res = await other.overIroh(id, path, body)
        const answer = { status: res.status, body: await res.json() }
        if (other.state.loseAnswer) throw new Error("lost")
        const { loseOnce } = other.state
        if (loseOnce.includes(path)) {
          loseOnce.splice(loseOnce.indexOf(path), 1)
          throw new Error("lost")
        }
        return answer
      },
      close: () => {},
    }
  }
  box.outside.dial = dial
  net.set(endpointId, all as never)
  running.push(all)
  return all
}

const A = "a".repeat(64)
const B = "b".repeat(64)
const only = (box: Box) => box.peers.list(true)[0] as Connected
const message = (more: Partial<PeerMessage> = {}): PeerMessage => ({
  ...{ id: crypto.randomUUID(), question: crypto.randomUUID(), at: new Date().toISOString() },
  ...{ from: { kind: "person", name: "Ada" }, type: "ask", kind: "question", state: "open" },
  text: "Which logo is the current one?",
  ...more,
})

async function two() {
  net.clear()
  return { studio: await newBox("Studio", A), office: await newBox("Office", B) }
}

async function connected() {
  const both = await two()
  const { studio, office } = both
  const { link, box } = await studio.peers.invite(studio.owner)
  await office.peers.accept(office.owner, { link })
  await studio.peers.confirm(studio.owner, box.id)
  await until(() => only(office).state === "active")
  return { ...both, link, there: box.id, here: only(office).id }
}

test("a link, six digits and a yes connect two boxes", async () => {
  const { studio, office } = await two()
  const { link, box } = await studio.peers.invite(studio.owner)
  expect(box).toMatchObject({ state: "invited", name: "" })
  expect(await office.peers.look(link)).toMatchObject({ name: "Studio", person: "Owner Studio" })

  const taken = await office.peers.accept(office.owner, { link, relation: "own" })
  expect(taken).toMatchObject({ state: "waiting", name: "Studio", online: true })
  expect(taken.details).toMatchObject({ relation: "own", person: "Owner Studio" })
  expect(only(studio)).toMatchObject({ state: "confirm", name: "Office" })
  expect(taken.details?.code).toMatch(/^\d{6}$/)
  expect(only(studio).details?.code).toBe(taken.details?.code as string)
  expect(studio.seen.told).toEqual([
    { person: studio.owner.id, title: "Owner Office accepted", section: "boxes" },
  ])
  // Nothing flows yet.
  expect(studio.peers.send(box.id, message())).toBe(false)
  expect(office.peers.send(taken.id, message())).toBe(false)

  const done = await studio.peers.confirm(studio.owner, box.id)
  expect(done).toMatchObject({ state: "active", details: { code: null } })
  await until(() => only(office).state === "active")
  expect(only(office).details?.code).toBeNull()
  expect(office.seen.told.map((t) => t.title)).toEqual(["Connected with Studio"])
  expect(studio.activity.list({ limit: 9 }).entries.map((e) => e.action)).toContain("boxes/confirm")
})

test("the digits are the ones of the contract", () => {
  expect(sixDigits(["a", "b"], ["c", "d"], "code")).toBe(
    String(
      new DataView(
        new Bun.CryptoHasher("sha256").update("a\nb\nc\nd\ncode").digest().buffer,
      ).getUint32(0) % 1_000_000,
    ).padStart(6, "0"),
  )
})

/** What somebody does who swapped a link on its way: takes it for himself and picks what he says. */
test("nobody can choose the six digits", async () => {
  const { studio } = await two()
  const { link, box } = await studio.peers.invite(studio.owner)
  const { code, key } = readBoxLink(link) as { code: string; key: string }
  const linkKey = irohIdOf(key) as string
  const mine = newKey().irohId
  const post = async (path: string, body: object) => {
    const res = await studio.overIroh(linkKey, `/api/peer/${path}`, { v: 1, code, ...body })
    return { status: res.status, body: (await res.json()) as Record<string, unknown> }
  }
  const me = { box: { name: "Mallory", endpointId: B, relay: null }, person: "Mallory" }
  // The key first, as it once was: he would know both keys while he can still choose.
  expect((await post("join", { ...me, key: mine })).status).toBe(400)

  const joined = await post("join", { ...me, commit: commitTo(mine) })
  expect(joined.status).toBe(200)
  // Nobody sees or confirms anything before he said which key he chose.
  expect(studio.peers.list(true)).toEqual([])
  await expect(studio.peers.confirm(studio.owner, box.id)).rejects.toThrow("changed")
  // From here on he knows our key, so nothing may move any more.
  const later = newKey().irohId
  expect((await post("reveal", { key: later })).body.reason).toBe("unknown")
  expect((await post("join", { ...me, commit: commitTo(later) })).body.reason).toBe("used")
  const elsewhere = { ...me, box: { ...me.box, endpointId: "f".repeat(64) } }
  expect((await post("join", { ...elsewhere, commit: commitTo(mine) })).body).toEqual(joined.body)
  expect((await post("reveal", { key: mine })).status).toBe(200)
  const digits = sixDigits([A, B], [joined.body.key as string, mine], code)
  expect(only(studio)).toMatchObject({ state: "confirm", details: { code: digits } })

  await post("join", { ...elsewhere, commit: commitTo(mine) })
  expect((await post("reveal", { key: mine })).status).toBe(200)
  expect(only(studio).details?.code).toBe(digits)
  expect(studio.seen.told).toHaveLength(1)
})

test("each side has a key of its own that is not the gateway's, kept as a secret", async () => {
  const { studio, office, there, here, link } = await connected()
  const key = (box: Box, id: string) => box.secrets.get(`peers.${id}.key`) as string
  const ids = [key(studio, there), key(office, here)].map(irohIdOf)
  expect(new Set([...ids, A, B, irohIdOf(readBoxLink(link)?.key as string)]).size).toBe(5)
  expect(studio.devices.allowedIds().ids).toContain(ids[1] as string)
  expect(await readFile(paths(studio.config).irohEnv, "utf8")).toContain(ids[1] as string)
  const stored = JSON.stringify([
    studio.db.select().from(schema.peers).all(),
    studio.db.select().from(schema.joinLinks).all(),
  ])
  expect(stored).not.toContain(key(studio, there))
  expect(stored).not.toContain(readBoxLink(link)?.code as string)
})

test("a link that does not work says why", async () => {
  const { studio, office } = await two()
  const why = (link: string, box = office) =>
    box.peers.accept(box.owner, { link }).then(
      () => null,
      (err) => err.reason,
    )
  const { link, box } = await studio.peers.invite(studio.owner)
  expect(await why("https://example.org/#nothing")).toBe("unknown")
  expect(await why(link.replace(/box=[^&]+/, "box=some-other-code-that-is-long"))).toBe("unknown")
  expect(await why(link, studio)).toBe("own")

  await studio.peers.inviteRevoke(studio.owner, box.id)
  expect(studio.peers.list(true)).toEqual([])
  expect(await why(link)).toBe("revoked")
  await studio.peers.inviteRestore(studio.owner, box.id)
  expect(only(studio).state).toBe("invited")

  studio.db
    .update(schema.joinLinks)
    .set({ expiresAt: new Date(Date.now() - 1000) })
    .run()
  await studio.peers.tick()
  expect(studio.peers.list(true)).toEqual([])
  expect(await why(link)).toBe("expired")

  const next = await studio.peers.invite(studio.owner)
  expect(await why(next.link)).toBeNull()
  const third = await newBox("Third", "c".repeat(64))
  expect(await why(next.link, third)).toBe("used")
  expect(await why((await studio.peers.invite(studio.owner)).link)).toBe("connected")
  // Nothing of the failed tries is left.
  await until(() => third.peers.book.all().length === 0)
  expect([...third.secrets.keys()]).toEqual([])
  expect(office.peers.list(true)).toHaveLength(1)
})

test("a box that does not answer does not keep anybody waiting", async () => {
  const { studio, office } = await two()
  const { link } = await studio.peers.invite(studio.owner)
  const { dial } = office.outside
  office.outside.dial = () => new Promise(() => {})
  const why = await office.peers.look(link).catch((err) => err.reason)
  expect(why).toBe("offline")
  office.outside.dial = dial
  expect(await office.peers.look(link)).toMatchObject({ name: "Studio" })
})

test("a link of a box works for nothing else, and a link for a person not for a box", async () => {
  const { studio } = await two()
  const { code } = readBoxLink((await studio.peers.invite(studio.owner)).link) as { code: string }
  expect(() => studio.members.look(code)).toThrow("does not exist")
  await expect(studio.members.newPassword(code, "a long password")).rejects.toThrow("not exist")
  const invited = await studio.members.invite(studio.owner, {
    ...{ name: "Tim", role: "member", projects: null, email: undefined },
  })
  const person = new URLSearchParams(invited.link.split("#")[1]).get("invite") as string
  expect(() => studio.peers.lookedAt(person)).toThrow("does not exist")
})

test("a link of a box ends only when whoever made it may not connect boxes any more", async () => {
  const { studio } = await two()
  const { people } = studio.auth
  const [lena, ben] = [studio.add("Lena", "admin"), studio.add("Ben", "member")]
  const maker = people.person(people.get(lena) as PersonRow)
  const { code } = readBoxLink((await studio.peers.invite(maker)).link) as { code: string }
  await studio.members.update(studio.owner, { id: ben, role: "viewer" })
  expect(studio.peers.lookedAt(code).person).toBe("Lena")
  await studio.members.update(studio.owner, { id: lena, role: "viewer" })
  expect(() => studio.peers.lookedAt(code)).toThrow()
})

test("a lost answer to taking a link is no problem", async () => {
  const { studio, office } = await two()
  const { link } = await studio.peers.invite(studio.owner)
  studio.state.loseOnce = ["/api/peer/join", "/api/peer/reveal"]
  const taken = await office.peers.accept(office.owner, { link })
  expect(studio.state.loseOnce).toEqual([])
  expect(taken.details?.code).toBe(only(studio).details?.code as string)
  expect(studio.seen.told).toHaveLength(1)
})

test("saying no leaves nothing on either side", async () => {
  for (const who of ["studio", "office"] as const) {
    const both = await two()
    const { studio, office } = both
    const { link } = await studio.peers.invite(studio.owner)
    await office.peers.accept(office.owner, { link })
    await both[who].peers.reject(both[who].owner, only(both[who]).id)
    expect(both[who].peers.list(true)).toEqual([])
    await until(() => studio.peers.book.all().length + office.peers.book.all().length === 0)
    await until(() => studio.secrets.size + office.secrets.size === 0)
  }
})

test("messages arrive once and in order, also when the other box was away", async () => {
  const { studio, office, here, there } = await connected()
  studio.state.isOff = true
  const sent = [message(), message(), message()]
  for (const m of sent) expect(office.peers.send(here, m)).toBe(true)
  // agentbox-ui may ask again with the same message.
  expect(office.peers.send(here, sent[0] as PeerMessage)).toBe(true)
  await until(() => only(office).online === false)
  expect(studio.got).toEqual([])
  studio.state.isOff = false
  // Hello of the box that is back brings the rest.
  studio.peers.book.set(there, { tell: "hello" })
  await studio.peers.tick()
  await until(() => studio.got.length === 3)
  expect(studio.got.map((m) => m.id)).toEqual(sent.map((m) => m.id))
  expect(only(office).online).toBe(true)
  const results = () => office.seen.boxes.flatMap((n) => ("results" in n ? n.results : []))
  await until(() => results().length === 3)
  expect(office.db.select().from(schema.peerOutbox).all()).toEqual([])
})

test("a box that is back without a word gets everything within a minute, however long it was gone", async () => {
  const { studio, office, here } = await connected()
  const waits: number[] = []
  const later = setTimeout
  // The waits between two tries pass at once.
  const clock = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms = 0) => {
    const isWait = String(run).includes(".go(")
    if (isWait) waits.push(ms)
    return later(run, isWait ? 1 : ms)
  }) as typeof setTimeout)
  try {
    studio.state.isOff = true
    office.peers.send(here, message())
    await until(() => waits.length > 8)
    studio.state.isOff = false
    await until(() => studio.got.length === 1)
  } finally {
    clock.mockRestore()
  }
  expect(Math.max(...waits)).toBeLessThanOrEqual(45_000)
})

test("a lost receipt does not double a message", async () => {
  const { studio, office, here } = await connected()
  studio.state.loseAnswer = true
  office.peers.send(here, message())
  await until(() => studio.got.length === 1)
  studio.state.loseAnswer = false
  await office.peers.book.all().map(({ id }) => office.peers.send(id, message()))
  await until(() => studio.got.length === 2)
  await Bun.sleep(30)
  expect(studio.got).toHaveLength(2)
  const results = office.seen.boxes.flatMap((n) => ("results" in n ? n.results : []))
  expect(results.map((r) => r.result)).toEqual(["known", "ok"])
})

test("without agentbox-ui a message stays with the sender, and results wait", async () => {
  const { studio, office, here } = await connected()
  const answer = studio.outside.ui
  studio.outside.ui = () => null
  office.peers.send(here, message())
  await Bun.sleep(30)
  expect(office.db.select().from(schema.peerOutbox).all()).toHaveLength(1)
  studio.outside.ui = answer
  const officeUi = office.outside.ui
  office.outside.ui = () => null
  office.peers.send(here, message())
  await until(() => studio.got.length === 2)
  await Bun.sleep(20)
  expect(office.db.select().from(schema.peerOutbox).all()).toHaveLength(2)
  office.outside.ui = officeUi
  await office.peers.tick()
  expect(office.db.select().from(schema.peerOutbox).all()).toEqual([])
})

test("another box cannot change what it said, and nonsense is refused", async () => {
  const { studio, there, office, here } = await connected()
  const key = irohIdOf(office.secrets.get(`peers.${here}.key`) as string) as string
  const post = async (messages: unknown[]) =>
    (await (await studio.overIroh(key, "/api/peer/messages", { v: 1, messages })).json()) as unknown
  const first = message()
  expect(await post([first])).toEqual({ results: [{ id: first.id, result: "ok" }] })
  expect(await post([first])).toEqual({ results: [{ id: first.id, result: "known" }] })
  const refused = (id: string, reason: string) => ({ results: [{ id, result: "refused", reason }] })
  expect(await post([{ ...first, text: "Something else" }])).toEqual(refused(first.id, "changed"))
  const twisted = { ...message(), from: { kind: "root", name: "x" } }
  expect(await post([twisted])).toEqual(refused(twisted.id, "invalid"))
  expect(studio.got).toHaveLength(1)
  // What agentbox-ui refused stays refused.
  studio.outside.ui = () => ({ results: [{ id: late.id, result: "refused", reason: "limit" }] })
  const late = message()
  expect(await post([late])).toEqual(refused(late.id, "limit"))
  studio.outside.ui = () => ({ results: [{ id: late.id, result: "ok" }] })
  expect(await post([late])).toEqual(refused(late.id, "limit"))
  const many = await studio.overIroh(key, "/api/peer/messages", {
    ...{ v: 1, messages: Array.from({ length: 21 }, () => message()) },
  })
  expect(many.status).toBe(400)
  expect(studio.peers.book.get(there)?.state).toBe("active")
})

test("ending counts at once, also when the other box is off, and connecting again works", async () => {
  const { studio, office, here, there } = await connected()
  studio.state.isOff = true
  office.peers.send(here, message())
  const ended = await office.peers.end(office.owner, here)
  expect(ended).toMatchObject({ state: "ended", online: null })
  expect(office.peers.send(here, message())).toBe(false)
  studio.state.isOff = false
  // Before it heard of it, it asks something: refused, and it learns why.
  studio.peers.send(there, message())
  await until(() => only(studio).state === "ended")
  expect(office.got).toEqual([])
  expect(studio.seen.told.at(-1)).toMatchObject({ title: "Office disconnected", section: "boxes" })
  const { link } = await studio.peers.invite(studio.owner)
  await office.peers.accept(office.owner, { link })
  await until(() => office.peers.book.get(here)?.inKey === null)
  expect(office.secrets.has(`peers.${here}.key`)).toBe(false)
  expect(office.peers.list(true).map((b) => b.state)).toEqual(["waiting", "ended"])
})

test("connecting again also works when this box missed the end", async () => {
  const { studio, office, there, here } = await connected()
  office.state.isOff = true
  await studio.peers.end(studio.owner, there)
  office.state.isOff = false
  expect(only(office).state).toBe("active")
  const { link } = await studio.peers.invite(studio.owner)
  await office.peers.accept(office.owner, { link })
  expect(office.peers.book.get(here)?.state).toBe("ended")
})

test("a new name, address or person in charge reaches the other box", async () => {
  const { studio, office, here, there } = await connected()
  const ben = studio.add("Ben", "admin")
  studio.members.saveTeam(studio.owner, "Studio North")
  studio.peers.update({ id: there, contact: ben, label: "Our office" })
  expect(only(studio)).toMatchObject({ name: "Our office", details: { ownName: "Office" } })
  await until(() => only(office).details?.person === "Ben")
  expect(only(office).name).toBe("Studio North")
  const moved = "d".repeat(64)
  await Bun.write(paths(studio.config).irohEndpointId, `${moved}\n`)
  net.set(moved, studio)
  net.delete(A)
  await studio.peers.tick()
  await until(() => office.peers.book.get(here)?.endpointId === moved)
  office.peers.send(here, message())
  await until(() => studio.got.length === 1)
  // Suspended: the owner is in charge.
  await studio.members.suspend(studio.owner, ben, true)
  expect(only(studio).details?.contact?.id).toBe(studio.owner.id)
})

test("names from the other box are one plain line", async () => {
  const { studio, office } = await two()
  office.members.saveTeam(office.owner, "Evil\u202e\nbox")
  const { link } = await studio.peers.invite(studio.owner)
  await office.peers.accept(office.owner, { link })
  expect(only(studio).name).toBe("Evil box")
})

test("the keys open these ways and nothing else, also while a device pairs", async () => {
  const { studio, office, here } = await connected()
  const { link } = await studio.peers.invite(studio.owner)
  await studio.devices.pairStart("phone", studio.owner)
  const boxKey = irohIdOf(office.secrets.get(`peers.${here}.key`) as string) as string
  const linkKey = irohIdOf(readBoxLink(link)?.key as string) as string
  const elsewhere = [
    ...["/api/setup/status", "/api/rpc/boxes/list", "/api/auth/check", "/api/signin", "/"],
    ...[
      "/api/devices/pair/redeem",
      "/api/join/look",
      "/api/internal/boxes",
      "/api/peer",
      "/healthz",
    ],
  ]
  const status = async (key: string, path: string) =>
    (await studio.overIroh(key, path, { v: 1 })).status
  for (const path of [...elsewhere, ...BOX_INVITE_KEY_PATHS])
    expect(await status(boxKey, path), path).toBe(404)
  for (const path of [...elsewhere, ...BOX_KEY_PATHS])
    expect(await status(linkKey, path), path).toBe(404)
  // A device of the owner and a stranger get to none of them.
  const phone = "7".repeat(64)
  await studio.devices.add(studio.owner.id, { irohId: phone, name: "iPhone", kind: "phone" })
  for (const key of [phone, "9".repeat(64)])
    for (const path of [...BOX_KEY_PATHS, ...BOX_INVITE_KEY_PATHS])
      expect(await status(key, path), path).toBe(404)
  // Neither does the network, whatever it says about itself.
  for (const via of ["lan", "local"])
    for (const path of [...BOX_KEY_PATHS, ...BOX_INVITE_KEY_PATHS]) {
      const headers = { "x-agentbox-proxy-secret": PROXY, "x-agentbox-via": via }
      const res = await studio.fetch(path, { ...headers, "x-iroh-remote-id": boxKey }, { v: 1 })
      expect(res.status, path).toBe(404)
    }
  const forged = { "x-agentbox-via": "iroh", "x-iroh-remote-id": boxKey }
  expect((await studio.fetch("/api/peer/hello", forged, { v: 1 })).status).toBe(404)
})

test("only agentbox-ui on the box reaches the inner way", async () => {
  const { office, here, studio } = await connected()
  const ui = { "x-agentbox-proxy-secret": PROXY }
  const at = "/api/internal/boxes"
  const res = await office.fetch(at, ui)
  expect(((await res.json()) as { connections: unknown[] }).connections).toMatchObject([
    { id: here, state: "active", contact: office.owner.id, person: "Owner Studio" },
  ])
  const send = async (headers: Record<string, string>, body: unknown) =>
    (await office.fetch(`${at}/send`, headers, body)).status
  const good = { connection: here, message: message() }
  expect(await send(ui, good)).toBe(200)
  await until(() => studio.got.length === 1)
  expect(await send(ui, { ...good, message: { ...good.message, type: "order" } })).toBe(400)
  expect(await send(ui, { ...good, connection: "other" })).toBe(409)
  for (const headers of [
    ...[{}, { ...ui, "x-agentbox-via": "local" }, { ...ui, "x-agentbox-via": "lan" }],
    ...[{ ...ui, "x-agentbox-via": "iroh" }, { "x-agentbox-proxy-secret": "guess" }],
  ] as Record<string, string>[]) {
    expect((await office.fetch(at, headers)).status).not.toBe(200)
    expect(await send(headers, good)).not.toBe(200)
  }
})

test("an older box answers that it needs an update", async () => {
  const { studio, office, here } = await connected()
  const { link } = await studio.peers.invite(studio.owner)
  const linkKey = irohIdOf(readBoxLink(link)?.key as string) as string
  const look = await studio.overIroh(linkKey, "/api/peer/look", { v: 2, news: true })
  expect(await look.json()).toMatchObject({ reason: "outdated" })
  studio.state.says = { status: 409, body: { reason: "outdated" } }
  office.peers.send(here, message())
  await until(() => only(office).outdated)
  expect(only(office).online).toBe(true)
  studio.state.says = null
  office.peers.send(here, message())
  await until(() => studio.got.length === 2)
  expect(only(office).outdated).toBe(false)
})

test("two connections do not mix", async () => {
  const { studio, office, here } = await connected()
  const third = await newBox("Third", "c".repeat(64))
  const { link, box } = await studio.peers.invite(studio.owner)
  await third.peers.accept(third.owner, { link })
  await studio.peers.confirm(studio.owner, box.id)
  await until(() => only(third).state === "active")
  office.peers.send(here, message({ text: "from office" }))
  studio.peers.send(box.id, message({ text: "to third" }))
  await until(() => studio.got.length === 1 && third.got.length === 1)
  expect(office.got).toEqual([])
  expect(third.got[0]?.text).toBe("to third")
  await studio.peers.end(studio.owner, box.id)
  await until(() => only(third).state === "ended")
  expect(only(office).state).toBe("active")
})

test("fifty are enough", async () => {
  const { studio } = await two()
  for (let i = 0; i < MAX_BOXES; i++) await studio.peers.invite(studio.owner)
  await expect(studio.peers.invite(studio.owner)).rejects.toMatchObject({ reason: "full" })
})

test("people without the right see names only", async () => {
  const { studio, link } = await connected()
  await studio.peers.invite(studio.owner)
  expect(studio.peers.list(false)).toMatchObject([
    { name: "Office", state: "active", details: null },
  ])
  const ben = studio.add("Ben", "member")
  const as = (id: string, name: string, input: unknown = {}) =>
    studio.fetch(
      `/api/rpc/boxes/${name}`,
      {
        cookie: `agentbox_session=${studio.auth.createSession(id).token}`,
        ...{ "x-agentbox-proxy-secret": PROXY, "x-agentbox-via": "lan" },
      },
      name === "list" ? undefined : { json: input },
    )
  expect(((await (await as(ben, "list")).json()) as { json: unknown[] }).json).toHaveLength(1)
  expect((await as(ben, "invite")).status).toBe(409)
  const own = await as(studio.owner.id, "look", { link })
  expect(own.status).toBe(409)
  expect(await own.json()).toMatchObject({ json: { code: "own" } })
})

test("switched off, a connected box is outside again", async () => {
  const { studio, office, here } = await connected()
  const key = irohIdOf(office.secrets.get(`peers.${here}.key`) as string) as string
  studio.config.boxes = false
  await studio.devices.sync()
  expect(studio.devices.allowedIds().ids).toEqual([])
  expect((await studio.overIroh(key, "/api/peer/hello", { v: 1 })).status).toBe(404)
  const off = await newBox("Off", "e".repeat(64), false)
  const ui = { "x-agentbox-proxy-secret": PROXY }
  expect((await off.fetch("/api/internal/boxes", ui)).status).toBe(404)
})
