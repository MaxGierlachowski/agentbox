import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  ACTOR_HEADER,
  type CloudPerson,
  decodeActor,
  FIXED_ROLES,
  type FixedRole,
  NOT_FOR_ACE,
  PLAIN_ACCESS,
  PROCEDURE_ACCESS,
  type Procedure,
  RIGHTS,
} from "@workspace/contract"
import { openDb, schema } from "@workspace/infra/db"
import { eq } from "drizzle-orm"
import type { Caller } from "../auth/auth"
import { type Config, loadConfig, paths } from "../config"
import { irohIdOf, LinkRefused } from "./links"
import type { PersonRow } from "./people"
import { CLI, PROXY, testBox } from "./test-box"

let dir: string
let config: Config
const IPHONE = "1".repeat(64)
const LAPTOP = "2".repeat(64)
const DAY = 24 * 60 * 60 * 1000

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "agentbox-team-"))
  const places = { dataDir: dir, etcDir: dir, runtimeDir: dir, home: dir }
  config = { ...loadConfig("production", places), lanUrl: "https://192.168.1.50:8443" }
  await Bun.write(paths(config).irohEndpointId, "endpoint123\n")
})
afterEach(() => rm(dir, { recursive: true, force: true }))

/** A box with the owner Ada. `join` adds more people, `rpc` calls as one of them. */
function team() {
  const box = testBox(openDb(":memory:"), config)
  const { people } = box.auth
  const add = (name: string, role: string, more: Partial<PersonRow> = {}) =>
    people.add({ name, role, username: name.toLowerCase(), passwordHash: "x", ...more }).id
  const ada = add("Ada", "owner")
  const who = (id: string) => people.person(people.get(id) as PersonRow)
  const fetch = (path: string, headers: Record<string, string>, body?: unknown) =>
    box.app.fetch(
      new Request(`http://127.0.0.1:7777${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { host: "127.0.0.1:7777", "content-type": "application/json", ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    )
  const signedIn = (id: string) => ({
    cookie: `agentbox_session=${box.auth.createSession(id).token}`,
    ...{ "x-agentbox-proxy-secret": PROXY, "x-agentbox-via": "lan" },
  })
  const rpcWith = async (headers: Record<string, string>, name: string, input: unknown = {}) => {
    const res = await fetch(`/api/rpc/${name}`, headers, { json: input })
    const { json } = (await res.json()) as { json: Record<string, unknown> }
    return { status: res.status, json }
  }
  const rpc = (id: string, name: string, input?: unknown) => rpcWith(signedIn(id), name, input)
  const ace = (name: string, input?: unknown) =>
    rpcWith({ authorization: `Bearer ${CLI}` }, name, input)
  const gateway = () => readFile(paths(config).irohEnv, "utf8").catch(() => "")
  return { ...box, people, add, ada, who, fetch, signedIn, rpc, ace, gateway }
}

const caller = (who: ReturnType<ReturnType<typeof team>["who"]> | null) => ({ who }) as Caller
const linkParams = (link: string) => new URLSearchParams(link.split("#")[1])

// ---- rights --------------------------------------------------------------------------------

test("every procedure lets in exactly the roles its right belongs to", async () => {
  const { gate, people, add } = team()
  const roles = Object.keys(FIXED_ROLES) as FixedRole[]
  const byRole = roles.map((role) => {
    const row = role === "owner" ? people.owner() : people.get(add(`P${role}`, role))
    return people.person(row as PersonRow)
  })
  const table: Record<string, FixedRole[]> = {}
  for (const name of Object.keys(PROCEDURE_ACCESS)) {
    const may = await Promise.all(byRole.map((who) => gate.procedure(caller(who), name, "POST")))
    table[name] = roles.filter((_, i) => may[i] === null)
  }
  const only = (list: FixedRole[]) =>
    Object.keys(table).filter((name) => String(table[name]) === String(list))
  expect(only(["owner"])).toEqual([
    "ai/setConnectionTrust",
    // Programs of the owner's own run foreign code and are typed into (ADR 0031).
    "programs/look",
    "programs/configure",
    "programs/screen",
    "programs/type",
    "members/transfer",
  ])
  expect(only([])).toEqual(["admin/issueOtp"])
  // Members give tasks, but manage nothing; viewers only get what is about themselves.
  expect(only(["owner", "admin", "member"])).toEqual(["onboarding/ideas"])
  const everybody = only(["owner", "admin", "member", "viewer"])
  expect(everybody.every((n) => PROCEDURE_ACCESS[n as Procedure] === "everyone")).toBe(true)
  expect(table["writes/answer"]).toEqual(["owner", "admin"])
  expect(table["browser/open"]).toEqual(["owner", "admin"])
})

test("a procedure without an entry is refused, to people and to Ace", async () => {
  const { gate, who, ada } = team()
  expect(await gate.procedure(caller(who(ada)), "new/thing", "POST")).not.toBeNull()
  expect(await gate.procedure(caller(null), "new/thing", "POST")).not.toBeNull()
})

test("every plain route is in PLAIN_ACCESS or named here: the way in, and what checks for itself", () => {
  const open = [
    ...["/healthz", "/api/setup/status", "/api/setup/claim", "/api/cloud/claim", "/api/auth/login"],
    ...["/api/auth/reset", "/auth/logout", "/auth/link", "/api/auth/check"],
    ...["/api/devices/pair/redeem", "/.well-known/agentbox", "/api/signin"],
    ...["/api/join/look", "/api/join/redeem", "/api/join/password"],
    ...["/api/connect/callback", "/mcp/:name"],
    // Between connected boxes: only the key of a link or a connection, and only the UI server of this box.
    ...["look", "join", "reveal", "ready", "hello", "messages", "end"].map((p) => `/api/peer/${p}`),
    ...["/api/internal/boxes", "/api/internal/boxes/*", "/api/internal/boxes/send"],
    // The gate of the procedures, "not found" and the console's pages.
    ...["/api/rpc/*", "/api/*", "/*"],
  ]
  const known = [...open, ...Object.keys(PLAIN_ACCESS)]
  const unknown = team().app.routes.filter(({ path }) => !known.includes(path))
  expect(unknown.map(({ method, path }) => `${method} ${path}`)).toEqual([])
})

test("a missing right is a 409 with its code, never a 401 or 403", async () => {
  const { add, rpc, fetch, signedIn } = team()
  const ben = add("Ben", "member")
  const answer = await rpc(ben, "members/list")
  expect(answer.status).toBe(409)
  expect(JSON.stringify(answer.json)).toContain("missing_right")
  for (const path of ["/api/download", "/api/auth/check?for=browser"]) {
    const res = await fetch(path, signedIn(ben))
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code: "missing_right" })
  }
  expect((await fetch("/api/auth/check", signedIn(ben))).status).toBe(200)
})

test("agentbox-ui hears who is asking, with rights and device", async () => {
  const { add, devices, fetch } = team()
  const ben = add("Jörg", "viewer", { username: "joerg", projects: ["p1"] })
  const device = await devices.add(ben, { irohId: IPHONE, name: "iPhone", kind: "phone" })
  const iroh = {
    ...{ "x-agentbox-proxy-secret": PROXY, "x-agentbox-via": "iroh", "x-iroh-remote-id": IPHONE },
  }
  const res = await fetch("/api/auth/check", iroh)
  expect(decodeActor(res.headers.get(ACTOR_HEADER))).toMatchObject({
    ...{ id: ben, name: "Jörg", role: "viewer", rights: ["board.view", "files.view"], device },
    projects: ["p1"],
  })
})

test("nobody gives what they do not have, and nobody changes the owner or themselves", async () => {
  const { add, ada, rpc, people } = team()
  const lead = add("Lead", "member", { rights: ["board.view", "cards.create", "members.manage"] })
  const admin = add("Admin", "admin")
  const ben = add("Ben", "viewer")
  const may = async (id: string, input: object) =>
    (await rpc(id, "members/update", input)).status === 200
  expect(await may(lead, { id: ben, role: "admin" })).toBe(false)
  expect(await may(lead, { id: ben, rights: ["board.view", "browser.use"] })).toBe(false)
  expect(await may(lead, { id: lead, rights: [...RIGHTS] })).toBe(false)
  expect(await may(lead, { id: admin, role: "viewer" })).toBe(false)
  expect(await may(admin, { id: ada, role: "viewer" })).toBe(false)
  expect(await may(admin, { id: ben, role: "owner" })).toBe(false)
  expect(await may(admin, { id: ben, rights: ["box.data"] })).toBe(false)
  expect(people.get(ben)).toMatchObject({ role: "viewer", rights: null })
  expect(await may(admin, { id: ben, rights: ["cards.all"] })).toBe(true)
  // Saved with everything it needs.
  expect(people.get(ben)?.rights).toEqual(["cards.own", "cards.all", "board.view"])
  // Whoever sees one project gives only that one.
  people.set(lead, { projects: ["p1"] })
  people.set(ben, { rights: ["board.view"], projects: ["p1"] })
  expect(await may(lead, { id: ben, projects: null })).toBe(false)
  expect(await may(lead, { id: ben, projects: ["p1", "p2"] })).toBe(false)
  expect(await may(lead, { id: ben, projects: [] })).toBe(true)
})

test("the owner's own programs are signed in and answered by the owner alone", async () => {
  const { add, ada, rpc, ace, seen } = team()
  // Alone with the owner Ace may otherwise do what she may.
  expect((await ace("programs/signIn", { id: "cli.mine" })).status).toBe(409)
  expect((await ace("programs/signIn", { id: "cli.gh" })).status).toBe(200)
  seen.programs.length = 0
  const admin = add("Lin", "admin")
  add("Ben", "member")
  // An admin or Ace could make it run another command with the program's secrets.
  for (const input of [{ id: "cli.mine", command: "run -- env" }, { id: "cli.mine" }])
    expect((await rpc(admin, "programs/signIn", input)).status).toBe(409)
  expect((await ace("programs/signIn", { id: "cli.mine" })).status).toBe(409)
  const answer = { flowId: "flow-mine", question: "q", text: "x" }
  expect((await rpc(admin, "programs/answer", answer)).status).toBe(409)
  expect(seen.programs).toEqual([])
  expect((await rpc(ada, "programs/signIn", { id: "cli.mine", command: "login" })).status).toBe(200)
  expect((await rpc(ada, "programs/answer", answer)).status).toBe(200)
  // Programs that Agentbox checked keep their rights: an admin starts and answers them.
  expect((await rpc(admin, "programs/signIn", { id: "cli.gh" })).status).toBe(200)
  const gh = { flowId: "flow-gh", question: "q", option: 0 }
  expect((await rpc(admin, "programs/answer", gh)).status).toBe(200)
  // Adding one is hers alone, too: `accept` can be had from `catalog/look` by others.
  const mine = { add: ["cli.mine"], accept: { "cli.mine": "a" } }
  expect((await rpc(admin, "toolkit/apply", mine)).status).toBe(409)
  // (The stub's run is no full answer; what counts is that the install went through.)
  expect((await rpc(ada, "toolkit/apply", mine)).status).not.toBe(409)
  expect((await rpc(admin, "toolkit/apply", { add: ["cli.gh"] })).status).not.toBe(409)
  expect(seen.programs).toEqual([
    "signIn cli.mine login",
    "answer flow-mine",
    "signIn cli.gh",
    "answer flow-gh",
    "apply cli.mine",
    "apply cli.gh",
  ])
})

test("Ace may do what everybody may for whom he works", async () => {
  const { add, ada, gate, seen } = team()
  const may = async (name: Procedure, method = "POST") =>
    (await gate.procedure(caller(null), name, method)) === null
  // Alone on the box, he works for the owner.
  expect(await may("toolkit/apply")).toBe(true)
  for (const name of NOT_FOR_ACE) expect(await may(name)).toBe(false)
  const ben = add("Ben", "member")
  // With more people and nobody known he only reads.
  expect(await may("toolkit/apply")).toBe(false)
  expect(await may("toolkit/get", "GET")).toBe(true)
  seen.asking = [ada]
  expect(await may("toolkit/apply")).toBe(true)
  seen.asking = [ada, ben]
  expect(await may("toolkit/apply")).toBe(false)
  expect(await may("toolkit/get", "GET")).toBe(false)
  seen.asking = [ada, "somebody else"]
  expect(await may("toolkit/apply")).toBe(false)
})

// ---- changes count at once -----------------------------------------------------------------

test("suspending keeps somebody out at once, and lets them back in with their devices", async () => {
  const { add, ada, rpc, fetch, signedIn, devices, gateway, seen, people } = team()
  const ben = add("Ben", "admin")
  const cookie = signedIn(ben)
  await devices.add(ben, { irohId: IPHONE, name: "iPhone", kind: "phone" })
  expect(await gateway()).toContain(IPHONE)
  expect((await rpc(ada, "members/suspend", { id: ben, suspended: true })).status).toBe(200)
  expect(await gateway()).not.toContain(IPHONE)
  expect((await fetch("/api/auth/check", cookie)).status).toBe(401)
  expect(seen.news).toEqual([{ id: ben, gone: true, actor: null }])
  expect(seen.browserEnded).toBe(1)
  await rpc(ada, "members/suspend", { id: ben, suspended: false })
  expect(await gateway()).toContain(IPHONE)
  expect(seen.news[1]).toMatchObject({ id: ben, gone: false, actor: { role: "admin" } })
  // The old session stays ended.
  expect((await fetch("/api/auth/check", cookie)).status).toBe(401)
  expect(people.active()).toBe(2)
})

test("removing ends devices, sessions and open invitations, but the name stays", async () => {
  const { add, ada, rpc, devices, gateway, members, people, who } = team()
  const ben = add("Ben", "admin")
  await devices.add(ben, { irohId: IPHONE, name: "iPhone", kind: "phone" })
  const given = { name: "Cleo", role: "viewer", projects: null }
  const { link } = await members.invite(who(ben), given)
  expect((await rpc(ada, "members/remove", { id: ben })).status).toBe(200)
  expect(await gateway()).not.toContain(IPHONE)
  expect(devices.list()).toHaveLength(0)
  expect(members.invites()).toHaveLength(0)
  expect(() => members.look(linkParams(link).get("invite") ?? "")).toThrow(LinkRefused)
  expect(members.directory().find((p) => p.id === ben)).toMatchObject({ name: "Ben", gone: true })
  // Name and device are free again.
  const next = people.add({ name: "Ben", role: "viewer", username: "ben" }).id
  await devices.add(next, { irohId: IPHONE, name: "iPhone", kind: "phone" })
  expect(devices.list(next)).toHaveLength(1)
})

test("only losing the browser ends its streams", async () => {
  const { add, ada, members, who, seen } = team()
  const ben = add("Ben", "admin")
  const without = FIXED_ROLES.admin.filter((r) => r !== "usage.view")
  await members.update(who(ada), { id: ben, rights: without })
  expect(seen.browserEnded).toBe(0)
  await members.update(who(ada), { id: ben, role: "member" })
  expect(seen.browserEnded).toBe(1)
  expect(seen.news).toHaveLength(2)
})

test("the owner can hand over, once and only as the owner", async () => {
  const { add, ada, rpc, people, who } = team()
  const ben = add("Ben", "admin", { projects: ["p1"] })
  expect((await rpc(ben, "members/transfer", { id: ben })).status).toBe(409)
  expect((await rpc(ada, "members/transfer", { id: ben })).status).toBe(200)
  expect(people.owner()?.id).toBe(ben)
  expect(who(ben)).toMatchObject({ projects: null, rights: [...RIGHTS] })
  expect(who(ada).role).toBe("admin")
  expect((await rpc(ada, "members/transfer", { id: ada })).status).toBe(409)
})

// ---- roles ---------------------------------------------------------------------------------

test("own roles: a change counts for everybody who has it, removing asks for another", async () => {
  const { add, ada, members, who, seen, rpc } = team()
  const role = await members.saveRole(who(ada), { name: "Support", rights: ["cards.create"] })
  expect(role).toMatchObject({ rights: ["cards.create", "board.view"], used: 0, fixed: false })
  const ben = add("Ben", role.id)
  await members.saveRole(who(ada), { id: role.id, name: "Support", rights: ["usage.view"] })
  expect(who(ben).rights).toEqual(["usage.view"])
  expect(seen.news.at(-1)).toMatchObject({ id: ben, actor: { rights: ["usage.view"] } })
  expect(members.removeRole(who(ada), role.id)).rejects.toThrow("still has this role")
  await members.removeRole(who(ada), role.id, "viewer")
  expect(who(ben)).toMatchObject({ role: "viewer", rights: ["board.view", "files.view"] })
  const fixed = { id: "viewer", name: "x", rights: [] }
  expect((await rpc(ada, "members/saveRole", fixed)).status).not.toBe(200)
})

test("nobody changes a role that may do more than they, or their own", async () => {
  const { add, ada, members, who } = team()
  const strong = await members.saveRole(who(ada), { name: "Strong", rights: ["box.data"] })
  const own = await members.saveRole(who(ada), { name: "Lead", rights: ["members.manage"] })
  const lead = who(add("Lead", own.id))
  const change = (id: string) => members.saveRole(lead, { id, name: "x", rights: [] })
  expect(change(strong.id)).rejects.toThrow("more than you")
  expect(change(own.id)).rejects.toThrow("your own role")
  expect(members.removeRole(lead, strong.id)).rejects.toThrow("more than you")
})

// ---- invitations ---------------------------------------------------------------------------

const PASSWORD = "correct horse battery"
const cleo = { name: "Cleo", login: "cleo@example.com", password: PASSWORD }

test("an invitation works once and makes the person it was for", async () => {
  const { ada, members, who, gateway, people, seen, activity, auth, db } = team()
  const given = { name: "Cleo", role: "member", projects: ["p1"] }
  const { link, lanLink, invite } = await members.invite(who(ada), given)
  const code = linkParams(link).get("invite") ?? ""
  const key = irohIdOf(linkParams(link).get("key") ?? "") ?? ""
  expect(lanLink).toBe(`https://192.168.1.50:8443/join/#invite=${code}`)
  expect(await gateway()).toContain(key)
  // The database knows neither code nor key.
  const saved = JSON.stringify(db.select().from(schema.joinLinks).all())
  expect(saved).not.toContain(code)
  expect(members.look(code)).toMatchObject({ kind: "invite", name: "Cleo", invitedBy: "Ada" })
  const device = { irohId: IPHONE, name: "iPhone", kind: "phone" as const }
  const { id } = await members.join({ code, ...cleo, device })
  expect(who(id)).toMatchObject({ role: "member", projects: ["p1"] })
  expect(await gateway()).toContain(IPHONE)
  expect(await gateway()).not.toContain(key)
  expect(await auth.verifyLogin("CLEO@example.com", PASSWORD)).toMatchObject({ id })
  expect(seen.told).toEqual([{ person: ada, title: "Cleo joined" }])
  expect(activity.list({ person: id, limit: 5 }).entries[0]?.action).toBe("join/redeem")
  const again = members.join({ code, ...cleo, login: "other" })
  expect(again).rejects.toMatchObject({ reason: "used" })
  expect(people.active()).toBe(2)
  expect(members.invites().find((i) => i.id === invite.id)).toBeUndefined()
})

test("two devices with the same link: one wins", async () => {
  const { ada, members, who, people } = team()
  const { link } = await members.invite(who(ada), { name: "Cleo", role: "viewer", projects: null })
  const code = linkParams(link).get("invite") ?? ""
  const both = await Promise.allSettled([
    members.join({ code, ...cleo }),
    members.join({ code, ...cleo, login: "second" }),
  ])
  expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1)
  expect(people.active()).toBe(2)
})

test("a link that does not work says why", async () => {
  const { ada, members, who, db } = team()
  const reason = (link: string) => {
    try {
      members.look(linkParams(link).get("invite") ?? "")
      return null
    } catch (err) {
      return (err as LinkRefused).reason
    }
  }
  const first = await members.invite(who(ada), { name: "C", role: "viewer", projects: null })
  const second = await members.inviteRenew(who(ada), first.invite.id)
  expect(reason(first.link)).toBe("renewed")
  expect(reason(second.link)).toBeNull()
  db.update(schema.joinLinks)
    .set({ expiresAt: new Date(Date.now() - 1000) })
    .run()
  expect(reason(second.link)).toBe("expired")
  const third = await members.inviteRenew(who(ada), first.invite.id)
  await members.inviteRevoke(who(ada), first.invite.id)
  expect(reason(third.link)).toBe("revoked")
  expect(reason("x#invite=never-seen-before")).toBe("unknown")
})

test("a taken name or device leaves the invitation open", async () => {
  const { ada, members, who, devices } = team()
  await devices.add(ada, { irohId: LAPTOP, name: "Mac", kind: "laptop" })
  const { link } = await members.invite(who(ada), { name: "C", role: "viewer", projects: null })
  const code = linkParams(link).get("invite") ?? ""
  expect(members.join({ code, ...cleo, login: "ada" })).rejects.toThrow("signs in with this")
  const device = { irohId: LAPTOP, name: "Mine", kind: "laptop" as const }
  expect(members.join({ code, ...cleo, device })).rejects.toThrow("belongs to somebody else")
  await Bun.sleep(300)
  expect(members.look(code).name).toBe("C")
  expect(devices.list(ada)).toHaveLength(1)
})

test("a mail goes out only with a link of that invitation", async () => {
  const { ada, members, who, teamMail } = team()
  const sent: { to: string; text: string }[] = []
  teamMail.send = async (mail) => void sent.push(mail)
  const email = "cleo@example.com"
  const invite = (name: string) =>
    members.invite(who(ada), { name, email, role: "viewer", projects: null })
  const [one, two] = [await invite("One"), await invite("Two")]
  const send = (link: string) => members.inviteSend(who(ada), one.invite.id, link)
  expect(send(two.link)).rejects.toThrow("does not belong")
  const mixed = linkParams(one.link)
  mixed.set("key", linkParams(two.link).get("key") ?? "")
  expect(send(`x#${mixed}`)).rejects.toThrow("does not belong")
  expect(sent).toHaveLength(0)
  const evil = one.link.replace(/^[^#]*/, "https://evil.example/")
  await send(evil)
  expect(sent[0]?.text).toContain(one.link)
  expect(sent[0]?.text).not.toContain("evil")
})

test("a reset link sets a new password once and ends the sessions", async () => {
  const { add, ada, members, who, auth, fetch, signedIn } = team()
  const ben = add("Ben", "member")
  const cookie = signedIn(ben)
  const { link } = (await members.resetLink(who(ada), ben)) as { link: string }
  const code = linkParams(link).get("invite") ?? ""
  expect(members.look(code)).toMatchObject({ kind: "password", name: "Ben" })
  expect(members.join({ code, ...cleo })).rejects.toMatchObject({ reason: "unknown" })
  await members.newPassword(code, PASSWORD)
  expect(await auth.verifyLogin("ben", PASSWORD)).toMatchObject({ id: ben })
  expect((await fetch("/api/auth/check", cookie)).status).toBe(401)
  expect(members.newPassword(code, PASSWORD)).rejects.toMatchObject({ reason: "used" })
})

test("a link ends once whoever made it could not make it any more", async () => {
  const { add, ada, members, who, people, gateway, rpc } = team()
  const admin = add("Admin", "admin")
  const ben = add("Ben", "member")
  const invited = { name: "Cleo", role: "admin", projects: null }
  const invite = await members.invite(who(admin), invited)
  const reset = (await members.resetLink(who(admin), ben)) as { link: string }
  const codeOf = (link: string) => linkParams(link).get("invite") ?? ""
  const keyOf = (link: string) => irohIdOf(linkParams(link).get("key") ?? "") ?? ""
  await rpc(ada, "members/update", { id: admin, role: "viewer" })
  expect(members.join({ code: codeOf(invite.link), ...cleo })).rejects.toMatchObject({
    reason: "revoked",
  })
  expect(members.newPassword(codeOf(reset.link), PASSWORD)).rejects.toMatchObject({
    reason: "revoked",
  })
  expect(await gateway()).not.toContain(keyOf(invite.link))
  // Somebody else may still renew the invitation.
  await members.inviteRenew(who(ada), invite.invite.id)

  // The other way round: the person of the link may more by now.
  people.set(admin, { role: "member", rights: ["board.view", "members.manage"] })
  people.set(ben, { role: "viewer", rights: ["board.view"] })
  const early = (await members.resetLink(who(admin), ben)) as { link: string }
  await rpc(ada, "members/update", { id: ben, role: "admin" })
  expect(members.newPassword(codeOf(early.link), PASSWORD)).rejects.toMatchObject({
    reason: "revoked",
  })
  // Changes that touch nobody's rights leave links alone.
  const kept = await members.invite(who(ada), { ...invited, name: "Dora" })
  await rpc(ben, "members/updateMe", { color: "teal" })
  expect(members.look(codeOf(kept.link)).name).toBe("Dora")
})

test("a role in an open invitation is changed only by whoever may give its projects", async () => {
  const { add, ada, members, who, people, rpc } = team()
  const role = await members.saveRole(who(ada), { name: "Watcher", rights: ["board.view"] })
  await members.invite(who(ada), { name: "Cleo", role: role.id, projects: null })
  const lead = add("Lead", "admin", { projects: ["p1"] })
  const more = { id: role.id, name: "Watcher", rights: ["board.view", "cards.create"] }
  expect((await rpc(lead, "members/saveRole", more)).status).not.toBe(200)
  people.set(lead, { projects: null })
  expect((await rpc(lead, "members/saveRole", more)).status).toBe(200)
})

// ---- oneself -------------------------------------------------------------------------------

test("a new password needs the current one and keeps only this session", async () => {
  const { ada, rpc, auth, fetch, signedIn, db } = team()
  await auth.setPassword(ada, PASSWORD)
  const other = signedIn(ada)
  const next = "another long password"
  expect((await rpc(ada, "members/setPassword", { current: "wrong", next })).status).not.toBe(200)
  expect((await fetch("/api/auth/check", other)).status).toBe(200)
  expect((await rpc(ada, "members/setPassword", { current: PASSWORD, next })).status).toBe(200)
  expect((await fetch("/api/auth/check", other)).status).toBe(401)
  expect(db.select().from(schema.sessions).all()).toHaveLength(1)
})

test("people change their own name, but take nobody's address", async () => {
  const { add, ada, rpc, people } = team()
  const ben = add("Ben", "viewer")
  people.set(ada, { email: "ada@example.com" })
  expect((await rpc(ben, "members/updateMe", { name: "Benno" })).status).toBe(200)
  expect(people.get(ben)?.name).toBe("Benno")
  for (const change of [{ email: "Ada@example.com" }, { username: "ada" }, { username: null }])
    expect((await rpc(ben, "members/updateMe", change)).status).not.toBe(200)
})

test("nobody takes the name of somebody else, or Ace's", async () => {
  const { add, ada, rpc, members, who, people } = team()
  const ben = add("Ben", "member")
  for (const name of [
    "Ada",
    "  aDA ",
    "Ａda",
    "A\u200bda",
    "A\u2800da",
    "Ad\u0007a",
    "\u200b",
    "Ace",
  ])
    expect((await rpc(ben, "members/updateMe", { name })).status).not.toBe(200)
  expect(people.get(ben)?.name).toBe("Ben")
  expect((await rpc(ben, "members/updateMe", { name: "BEN" })).status).toBe(200)
  const { link } = await members.invite(who(ada), { name: "C", role: "viewer", projects: null })
  const code = linkParams(link).get("invite") ?? ""
  expect((await members.join({ code, ...cleo, name: "ada" })).name).toBe("ada 2")
})

test("devices: everybody sees their own, managers those of people below them", async () => {
  const { add, ada, rpc, devices } = team()
  const ben = add("Ben", "member")
  const id = await devices.add(ada, { irohId: LAPTOP, name: "Mac", kind: "laptop" })
  await devices.add(ben, { irohId: IPHONE, name: "iPhone", kind: "phone" })
  const seen = async (as: string, input?: object) =>
    ((await rpc(as, "devices/list", input)).json as unknown as { name: string }[]).map?.(
      (d) => d.name,
    )
  expect(await seen(ben)).toEqual(["iPhone"])
  expect(await seen(ada, { person: ben })).toEqual(["iPhone"])
  expect((await rpc(ben, "devices/list", { person: ada })).status).not.toBe(200)
  expect((await rpc(ben, "devices/revoke", { id })).status).not.toBe(200)
  expect(devices.list(ada)).toHaveLength(1)
})

test("only the owner trusts a claude.ai connection; Ace and his agents never can", async () => {
  const { add, rpc, ace } = team()
  const input = { name: "Gmail", trusted: true }
  // Alone on the box Ace may do what the owner may, but not this.
  const alone = await ace("ai/setConnectionTrust", input)
  expect(alone).toMatchObject({
    status: 409,
    json: { message: "Only people can do this, in the app." },
  })
  const admin = add("Ben", "admin")
  expect((await rpc(admin, "ai/setConnectionTrust", input)).status).toBe(409)
})

// ---- activity ------------------------------------------------------------------------------

test("the activity names who did what, newest first, in pages", async () => {
  const { add, ada, rpc, activity, ace } = team()
  const ben = add("Ben", "viewer")
  await rpc(ada, "members/saveTeam", { name: "Lab" })
  await rpc(ada, "members/update", { id: ben, role: "member" })
  await rpc(ada, "members/suspend", { id: ben, suspended: true })
  const first = activity.list({ limit: 2 })
  expect(first.entries.map((e) => [e.by.name, e.action, e.target])).toEqual([
    ["Ada", "members/suspend", "Ben"],
    ["Ada", "members/update", "Ben"],
  ])
  const rest = activity.list({ limit: 2, before: first.next ?? "" })
  expect(rest).toMatchObject({ entries: [{ action: "members/saveTeam" }], next: null })
  expect((await ace("members/saveTeam", { name: "Mine" })).status).toBe(409)
  expect(activity.list({ limit: 9 }).entries).toHaveLength(3)
})

// ---- Agentbox Cloud ------------------------------------------------------------------------

const cloud = (id: string, role: CloudPerson["role"], more: Partial<CloudPerson> = {}) => ({
  ...{ id, name: id.toUpperCase(), email: `${id}@example.com`, role },
  ...more,
})
function cloudTeam() {
  const box = team()
  box.people.set(box.ada, { authProvider: "cloud", externalId: "ada", email: "ada@example.com" })
  const names = () => box.people.present().map((p) => `${p.name}:${p.role}`)
  return { ...box, names }
}

test("a box of the Cloud goes by its own name until its team gets one", () => {
  const cloud = { name: "ada-box", access: "https://cloud.test/access", sync: async () => true }
  const { members, auth } = testBox(openDb(":memory:"), config, null, cloud)
  expect(members.team().name).toBe("ada-box")
  const ada = auth.people.add({ name: "Ada", role: "owner", username: "ada", passwordHash: "x" })
  members.saveTeam(auth.people.person(ada), "Lovelace")
  expect(members.team().name).toBe("Lovelace")
})

test("the Cloud team is mirrored, but what was set on the box stays", async () => {
  const { members, names, people, ada, who } = cloudTeam()
  const list = [cloud("ada", "owner"), cloud("ben", "member"), cloud("cleo", "admin")]
  await members.syncCloud(list, new Date())
  expect(names()).toEqual(["ADA:owner", "BEN:member", "CLEO:admin"])
  expect(members.cloudIds()).toEqual(["ben", "cleo"])
  const ben = people.byCloudId("ben")?.id ?? ""
  await members.update(who(ada), { id: ben, role: "viewer" })
  const cleo = people.byCloudId("cleo")?.id ?? ""
  await members.update(who(ada), { id: cleo, projects: ["p1"] })
  const moved = [list[0], cloud("ben", "admin"), cloud("cleo", "member")] as CloudPerson[]
  await members.syncCloud(moved, new Date())
  expect(names()).toEqual(["ADA:owner", "BEN:viewer", "CLEO:member"])
  expect(who(cleo).projects).toEqual(["p1"])
  await members.update(who(ada), { id: ben, asInCloud: true })
  await members.syncCloud(moved, new Date())
  expect(who(ben).role).toBe("admin")
  expect(members.remove(who(ada), ben)).rejects.toThrow("Agentbox Cloud")
})

test("a name from the Cloud does not cover up somebody here", async () => {
  const { members, names } = cloudTeam()
  const eve = cloud("eve", "member", { name: "Ada" })
  for (let i = 0; i < 2; i++) await members.syncCloud([cloud("ada", "owner"), eve], new Date())
  expect(names()).toEqual(["ADA:owner", "Ada 2:member"])
})

test("whoever leaves the Cloud team is out, people of the box stay", async () => {
  const { members, names, people, devices, add, activity } = cloudTeam()
  add("Local", "viewer")
  const both = [cloud("ada", "owner"), cloud("ben", "member")]
  await members.syncCloud(both, new Date())
  const ben = people.byCloudId("ben")?.id ?? ""
  await devices.add(ben, { irohId: IPHONE, name: "iPhone", kind: "phone" })
  await members.syncCloud([cloud("ada", "owner")], new Date())
  expect(names()).toEqual(["ADA:owner", "Local:viewer"])
  expect(devices.list()).toHaveLength(0)
  // An edge session from before does not bring them back, a new visit after it does.
  expect(people.fromEdge(cloud("ben", "member"), null)).toBeNull()
  expect(people.fromEdge(cloud("ben", "member"), new Date(Date.now() - DAY))).toBeNull()
  expect(people.fromEdge(cloud("ben", "admin"), new Date(Date.now() + 1000))).toMatchObject({
    ...{ id: ben, role: "admin" },
  })
  const actions = activity.list({ limit: 9 }).entries.map((e) => `${e.by.name} ${e.action}`)
  expect(actions).toEqual(["Agentbox cloud/removed", "Agentbox cloud/added"])
})

test("somebody who came after the list was asked for stays", async () => {
  const { members, people, names } = cloudTeam()
  const asOf = new Date(Date.now() - 5000)
  people.fromEdge(cloud("ben", "member"), new Date())
  await members.syncCloud([cloud("ada", "owner")], asOf)
  expect(names()).toEqual(["ADA:owner", "BEN:member"])
  await members.syncCloud([cloud("ada", "owner")], new Date(Date.now() + 1000))
  expect(names()).toEqual(["ADA:owner"])
})

test("a list for another owner, or without one, changes nothing", async () => {
  const { members, names } = cloudTeam()
  await members.syncCloud([cloud("ada", "owner"), cloud("ben", "member")], new Date())
  await members.syncCloud([cloud("eve", "owner")], new Date())
  await members.syncCloud([], new Date())
  expect(names()).toEqual(["ADA:owner", "BEN:member"])
})

test("two people never share an address: who is here keeps it", async () => {
  const { members, people, add } = cloudTeam()
  const local = add("Ben", "viewer", { email: "ben@example.com" })
  await members.syncCloud([cloud("ada", "owner"), cloud("ben", "member")], new Date())
  expect(people.byLogin("ben@example.com")?.id).toBe(local)
  expect(people.byCloudId("ben")?.email).toBe("")
})

test("suspended on the box stays suspended when the Cloud brings them back", async () => {
  const { members, people, who, ada, db } = cloudTeam()
  const both = [cloud("ada", "owner"), cloud("ben", "member")]
  await members.syncCloud(both, new Date())
  const ben = people.byCloudId("ben")?.id ?? ""
  await members.suspend(who(ada), ben, true)
  await members.syncCloud([cloud("ada", "owner")], new Date())
  await members.syncCloud(both, new Date())
  expect(people.inside(ben)).toBeNull()
  expect(
    db.select().from(schema.users).where(eq(schema.users.externalId, "ben")).all(),
  ).toHaveLength(1)
})
