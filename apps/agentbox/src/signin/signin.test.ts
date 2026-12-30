import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { openDb, schema } from "@workspace/infra/db"
import { type Config, loadConfig, paths } from "../config"
import { irohIdOf } from "../members/links"
import type { PersonRow } from "../members/people"
import { PROXY, testBox } from "../members/test-box"

let dir: string
let config: Config
const IPHONE = "1".repeat(64)
const LAPTOP = "2".repeat(64)
const PASSWORD = "correct horse battery"
const DOMAIN = "box.example.org"

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "agentbox-signin-"))
  const places = { dataDir: dir, etcDir: dir, runtimeDir: dir, home: dir }
  config = { ...loadConfig("production", places), lanUrl: "https://192.168.1.50:8443" }
  await Bun.write(paths(config).irohEndpointId, "endpoint123\n")
})
afterEach(() => rm(dir, { recursive: true, force: true }))

const door = { "x-agentbox-via": "lan", "x-agentbox-door": "1", host: DOMAIN }
const lan = { "x-agentbox-via": "lan", "x-forwarded-for": "192.168.1.7" }
const iroh = (id: string) => ({ "x-agentbox-via": "iroh", "x-iroh-remote-id": id })

/** A box with Ada, the owner, and Ben. */
async function box() {
  const b = testBox(openDb(":memory:"), config)
  const { people } = b.auth
  const passwordHash = await Bun.password.hash(PASSWORD, { algorithm: "argon2id", timeCost: 1 })
  const add = (name: string, role: string) =>
    people.add({ name, role, passwordHash, username: name.toLowerCase() }).id
  const ada = add("Ada", "owner")
  const ben = add("Ben", "member")
  const call = async (path: string, from: Record<string, string>, body?: unknown) => {
    const headers = {
      "x-agentbox-proxy-secret": PROXY,
      "content-type": "application/json",
      ...from,
    }
    const method = body === undefined ? "GET" : "POST"
    const res = await b.app.fetch(
      new Request(`http://127.0.0.1:7777${path}`, { method, headers, body: JSON.stringify(body) }),
    )
    const text = await res.text()
    const json = text.startsWith("{") ? JSON.parse(text) : null
    return { status: res.status, headers: res.headers, json, text }
  }
  const signIn = (from: Record<string, string>, login: string, password = PASSWORD, id = IPHONE) =>
    call("/api/signin", from, {
      ...{ login, password, device: { irohId: id, name: "iPhone", kind: "phone" } },
    })
  const rpc = (from: Record<string, string>, name: string, input: unknown = {}) =>
    call(`/api/rpc/${name}`, from, { json: input })
  const who = (id: string) => people.person(people.get(id) as PersonRow)
  const gateway = () => readFile(paths(config).irohEnv, "utf8").catch(() => "")
  return { ...b, people, ada, ben, call, signIn, rpc, who, gateway }
}

test("the right password lets in exactly this device, a wrong one nothing", async () => {
  const { signIn, gateway, devices, ben, seen, activity, people } = await box()
  const wrong = await signIn(door, "ben", "wrong")
  expect(wrong.status).toBe(400)
  expect(wrong.json.reason).toBe("password")
  expect(await gateway()).not.toContain(IPHONE)
  const right = await signIn(door, " BEN ")
  expect(right.json).toEqual({
    person: { id: ben, name: "Ben" },
    box: { name: "Agentbox", endpointId: "endpoint123", base: "/hermes", relay: null },
  })
  expect(right.headers.get("set-cookie")).toBeNull()
  expect(await gateway()).toContain(IPHONE)
  expect(await gateway()).not.toContain("ACCESS_MODE=open")
  expect(devices.list(ben)).toMatchObject([{ irohId: IPHONE, confirmed: true }])
  // The first device of all warns nobody.
  expect(seen.told).toHaveLength(0)
  expect(activity.list({ limit: 1 }).entries[0]).toMatchObject({
    ...{ action: "devices/add", target: "iPhone", by: { id: ben } },
  })
  // Signing in again: the same device, no second notice.
  people.set(ben, { lastSeenAt: new Date() })
  await signIn(door, "ben")
  expect(devices.list()).toHaveLength(1)
  expect(seen.told).toHaveLength(0)
  await signIn(door, "ben", PASSWORD, LAPTOP)
  expect(seen.told).toEqual([{ person: ben, title: "iPhone" }])
})

test("nobody can tell an unknown name from a wrong password, also after ten tries", async () => {
  const { signIn } = await box()
  const answers = async (login: string) => {
    const all: string[] = []
    for (let i = 0; i < 11; i++) {
      const { status, text } = await signIn(door, login, "wrong")
      all.push(`${status} ${text}`)
    }
    return all
  }
  const known = await answers("ben")
  expect(await answers("nobody")).toEqual(known)
  expect(known[9]).toStartWith("400")
  expect(known[10]).toStartWith("429")
  const { status, headers } = await signIn(door, "ben")
  expect(status).toBe(429)
  expect(Number(headers.get("retry-after"))).toBeGreaterThan(3500)
})

test("the limit does not tell which username belongs to an address", async () => {
  const { signIn, people, ben } = await box()
  people.set(ben, { email: "ben@example.com" })
  for (const [address, username] of [
    ["ben@example.com", "ben"],
    ["nobody@example.com", "nobody"],
  ] as const) {
    for (let i = 0; i < 11; i++) await signIn(door, address, "wrong")
    expect((await signIn(door, username, "wrong")).status).toBe(400)
  }
})

test("tries from outside block neither the own network nor paired devices", async () => {
  const { signIn, devices, ada } = await box()
  await devices.add(ada, { irohId: LAPTOP, name: "Mac", kind: "laptop" })
  // All at once: they count before the password is checked.
  const guesses = Array.from({ length: 70 }, (_, i) => signIn(door, `guess${i}`, "wrong"))
  const answers = (await Promise.all(guesses)).map((answer) => answer.status)
  expect(answers.filter((status) => status === 400)).toHaveLength(60)
  expect((await signIn(door, "ben")).status).toBe(429)
  expect((await signIn(lan, "ben")).status).toBe(200)
  expect((await signIn(iroh(LAPTOP), "ada", PASSWORD, "3".repeat(64))).status).toBe(200)
}, 20_000)

test("signing in does not use up the tries", async () => {
  const { signIn } = await box()
  for (let i = 0; i < 12; i++) expect((await signIn(door, "ben")).status).toBe(200)
})

test("whoever is suspended learns it after the right password only", async () => {
  const { signIn, members, who, ada, ben, gateway } = await box()
  await members.suspend(who(ada), ben, true)
  expect((await signIn(door, "ben", "wrong")).json.reason).toBe("password")
  const { status, json } = await signIn(door, "ben")
  expect([status, json.reason]).toEqual([409, "suspended"])
  expect(await gateway()).not.toContain(IPHONE)
  await members.remove(who(ada), ben)
  expect((await signIn(door, "ben")).json.reason).toBe("password")
})

test("a device goes to somebody else only over its own connection", async () => {
  const { signIn, devices, ada, ben, seen, rpc } = await box()
  await devices.add(ada, { irohId: IPHONE, name: "iPhone", kind: "phone" })
  await devices.add(ben, { irohId: LAPTOP, name: "Mac", kind: "laptop" })
  for (const from of [door, lan, iroh(LAPTOP)]) {
    const { status, json } = await signIn(from, "ben")
    expect([status, json.reason]).toEqual([409, "other_person"])
  }
  expect((await signIn(iroh(IPHONE), "ben")).status).toBe(200)
  expect(devices.list(ben)).toHaveLength(2)
  expect(devices.list(ada)).toHaveLength(0)
  expect(seen.news.at(-1)?.id).toBe(ada)
  expect((await rpc(iroh(IPHONE), "members/me")).json.json).toMatchObject({ id: ben })
})

test("over the domain only the two ways answer, and / leads to the web app", async () => {
  const { call, door: d } = await box()
  await d.save(DOMAIN)
  const hello = await call("/.well-known/agentbox", door)
  expect(hello.json).toEqual({ v: 1, kind: "box", name: "Agentbox" })
  const root = await call("/", door)
  expect(root.status).toBe(302)
  expect(root.headers.get("location")).toEndWith(`/#server=${DOMAIN}`)
  const closed = ["/login/", "/setup/", "/api/auth/login", "/api/auth/check", "/api/join/look"]
  for (const path of [...closed, "/api/rpc/system/info", "/api/setup/claim", "/api/download"])
    for (const body of [undefined, {}]) expect((await call(path, door, body)).status).toBe(404)
  await d.save(null)
  expect(d.domain()).toBeNull()
})

test("every web app may ask, without cookies, but only on the two ways", async () => {
  const { call, app } = await box()
  const origin = { ...lan, origin: "https://app.example.com", host: "192.168.1.50:8443" }
  const preflight = await app.fetch(
    new Request("http://127.0.0.1:7777/api/signin", {
      method: "OPTIONS",
      headers: {
        ...{ ...origin, "x-agentbox-proxy-secret": PROXY },
        ...{ "access-control-request-method": "POST" },
        "access-control-request-headers": "content-type",
      },
    }),
  )
  expect(preflight.status).toBe(204)
  expect(preflight.headers.get("access-control-allow-origin")).toBe("*")
  expect(preflight.headers.get("access-control-allow-credentials")).toBeNull()
  const answer = await call("/api/signin", origin, {})
  expect([answer.status, answer.headers.get("access-control-allow-origin")]).toEqual([400, "*"])
  const other = await call("/api/auth/login", origin, {})
  expect([other.status, other.headers.get("access-control-allow-origin")]).toEqual([403, null])
})

test("each key opens its own ways and nothing else", async () => {
  const { call, rpc, members, who, ada, gateway, auth, devices } = await box()
  const cookie = { ...lan, cookie: `agentbox_session=${auth.createSession(ada).token}` }
  const { key, endpointId } = (await rpc(cookie, "signin/makeKey")).json.json
  expect(endpointId).toBe("endpoint123")
  const service = irohIdOf(key) ?? ""
  const invited = await members.invite(who(ada), { name: "C", role: "viewer", projects: null })
  const oneTime = irohIdOf(new URLSearchParams(invited.link.split("#")[1]).get("key") ?? "") ?? ""
  expect(await gateway()).toContain(service)
  expect(await gateway()).toContain(oneTime)
  const signIn = ["/.well-known/agentbox", "/api/signin"]
  const joining = ["/api/join/look", "/api/join/redeem", "/api/join/password"]
  const others = ["/", "/login/", "/api/auth/check", "/api/devices/pair/redeem", "/api/rpc/auth/me"]
  const open = async (id: string) => {
    const all = [...signIn, ...joining, ...others]
    const answers = await Promise.all(
      all.map((path) => call(path, iroh(id), path === signIn[0] ? undefined : {})),
    )
    return all.filter((_, i) => answers[i]?.status !== 404)
  }
  expect(await open(service)).toEqual(signIn)
  expect(await open(oneTime)).toEqual(joining)
  // A key never becomes a device.
  expect(devices.add(ada, { irohId: service, name: "x", kind: "other" })).rejects.toThrow()
  expect((await rpc(cookie, "signin/removeKey")).json.json.key).toBeNull()
  expect(await gateway()).not.toContain(service)
})

test("joining over the link: a device gets in, a browser gets a session", async () => {
  const { call, members, who, ada, gateway } = await box()
  const invite = async () => {
    const given = { name: "Cleo", role: "viewer", projects: null }
    const { link } = await members.invite(who(ada), given)
    const params = new URLSearchParams(link.split("#")[1])
    return { code: params.get("invite"), id: irohIdOf(params.get("key") ?? "") ?? "" }
  }
  const one = await invite()
  const look = await call("/api/join/look", iroh(one.id), { code: one.code })
  expect(look.json).toMatchObject({ kind: "invite", name: "Cleo", invitedBy: "Ada" })
  const device = { irohId: IPHONE, name: "iPhone", kind: "phone" }
  const cleo = { name: "Cleo", login: "Cleo@Example.com", password: PASSWORD }
  const without = await call("/api/join/redeem", iroh(one.id), { code: one.code, ...cleo })
  expect(without.status).toBe(400)
  const taken = { code: one.code, ...cleo, login: "ada", device }
  expect((await call("/api/join/redeem", iroh(one.id), taken)).status).toBe(409)
  const joined = await call("/api/join/redeem", iroh(one.id), { code: one.code, ...cleo, device })
  expect(joined.json).toMatchObject({ ok: true, person: { name: "Cleo" }, server: null })
  expect(await gateway()).toContain(IPHONE)
  const again = await call("/api/join/look", lan, { code: one.code })
  expect([again.status, again.json.reason]).toEqual([410, "used"])
  expect((await call("/api/join/look", lan, { code: "x".repeat(20) })).status).toBe(404)

  const two = await invite()
  const web = { code: two.code, ...cleo, login: "cleo2" }
  const others = await call("/api/join/redeem", iroh(two.id), { ...web, device })
  expect([others.status, others.json.reason]).toEqual([409, "other_person"])
  // The link still works after that.
  const inBrowser = await call("/api/join/redeem", lan, web)
  expect(inBrowser.status).toBe(200)
  const cookie = (inBrowser.headers.get("set-cookie") ?? "").split(";")[0] ?? ""
  expect((await call("/api/auth/check", { ...lan, cookie })).status).toBe(200)
})

test("a device from before is asked once", async () => {
  const { rpc, devices, ada, db, members, who } = await box()
  await devices.add(ada, { irohId: IPHONE, name: "iPhone", kind: "phone" })
  db.update(schema.devices).set({ confirmedAt: null }).run()
  const me = async () => (await rpc(iroh(IPHONE), "members/me")).json.json
  expect((await me()).device).toMatchObject({ name: "iPhone", confirmed: false })
  await rpc(iroh(IPHONE), "devices/confirm")
  expect((await me()).device.confirmed).toBe(true)
  expect(members.me(who(ada), null).device).toBeNull()
})

test("a new password can sign out every other device", async () => {
  const { rpc, devices, ada } = await box()
  await devices.add(ada, { irohId: IPHONE, name: "iPhone", kind: "phone" })
  await devices.add(ada, { irohId: LAPTOP, name: "Mac", kind: "laptop" })
  const change = (current: string, next: string, more = {}) =>
    rpc(iroh(IPHONE), "members/setPassword", { current, next, ...more })
  const next = "another long password"
  expect((await change(PASSWORD, next)).status).toBe(200)
  expect(devices.list(ada)).toHaveLength(2)
  expect((await change(next, PASSWORD, { signOutDevices: true })).status).toBe(200)
  expect(devices.list(ada).map((d) => d.name)).toEqual(["iPhone"])
})

test("checking the domain says what is missing", async () => {
  const { door: d, call, outside, devices } = await box()
  await d.save(DOMAIN)
  const result = async () => (await d.check()).result
  const fail = (code: string) => async () => {
    throw Object.assign(new Error("x"), { code })
  }
  const arrives = (from: Record<string, string>) => async (url: string) => {
    const { pathname, search } = new URL(url)
    await call(pathname + search, from)
    return new Response()
  }
  outside.fetch = arrives(door)
  expect(await result()).toBe("ok")
  const service = irohIdOf(await devices.makeServiceKey()) ?? ""
  outside.fetch = arrives(iroh(service))
  expect(await result()).toBe("ok")
  outside.fetch = arrives(lan)
  expect(await d.check()).toMatchObject({ result: "other", message: expect.stringMatching(/Host/) })
  outside.fetch = async () => Response.json({ v: 1, kind: "box", name: "Another" })
  expect(await result()).toBe("other")
  outside.fetch = fail("DEPTH_ZERO_SELF_SIGNED_CERT")
  expect(await result()).toBe("certificate")
  outside.fetch = fail("ConnectionRefused")
  expect(await result()).toBe("unreachable")
  outside.lookup = fail("ENOTFOUND")
  expect(await result()).toBe("name")
})

test("opening the box to the outside needs its right, and is nothing for Ace", async () => {
  const { rpc, auth, ben } = await box()
  const cookie = { ...lan, cookie: `agentbox_session=${auth.createSession(ben).token}` }
  for (const name of ["signin/makeKey", "signin/removeKey", "signin/checkDoor"])
    expect((await rpc(cookie, name)).status).toBe(409)
})

test("no password, code or key gets into the log", async () => {
  const { log } = await import("../log")
  const lines: string[] = []
  const write = log.info
  const spy = (...args: unknown[]) => void lines.push(JSON.stringify(args))
  const levels = ["info", "warn", "error"] as const
  const kept = levels.map((level) => log[level])
  for (const level of levels) log[level] = spy as typeof write
  const { signIn, call, members, who, ada } = await box()
  await signIn(door, "ben", "my-secret-guess")
  await signIn(door, "ben")
  const { link } = await members.invite(who(ada), { name: "C", role: "viewer", projects: null })
  const code = new URLSearchParams(link.split("#")[1]).get("invite") ?? ""
  const bad = { code, name: "C", login: "ada", password: "my-secret-guess" }
  await call("/api/join/redeem", lan, bad)
  for (const [i, level] of levels.entries()) log[level] = kept[i] as typeof write
  expect(lines.length).toBeGreaterThan(0)
  for (const secret of ["my-secret-guess", PASSWORD, code])
    expect(lines.join("")).not.toContain(secret)
})
