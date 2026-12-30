import { describe, expect, spyOn, test } from "bun:test"
import {
  BrowserSignInStarted,
  CloudSignedIn,
  DEVICE_TICKET_TYP,
  type Me,
} from "@workspace/cloud-contract"
import { auditLog, boxes, browserSignIns, users } from "@workspace/cloud-db"
import { eq } from "drizzle-orm"
import { decodeJwt, decodeProtectedHeader } from "jose"
import { mockSub } from "../src/auth/mock-idp"
import { codeChallenge } from "../src/auth/oidc"
import { customerWithBox, ORIGIN, setup, type TestOptions } from "./helpers"

const PASSWORD = "correct horse battery"
const DEVICE = { irohId: "d".repeat(64), name: "iPhone", kind: "phone" as const }
const env = { EDGE_PUBLIC_KEY: "PdPA3OMak6K7sQFtXYwHtcZ0Ln0dWBLMNvFaB0upYQg" }

/** Alice has a box that is ready, Bob is in her team and may use it. Both have a password. */
async function twoPeople(options: TestOptions = {}) {
  const c = await customerWithBox("alice@example.com", "alice-box", { env, ...options })
  const { t, b: alice } = c
  await alice.rpc("team/invite", { email: "bob@example.com", role: "member" })
  const bob = await t.signUp("bob@example.com", "Bob")
  const { invites, user } = await bob.rpc<Me>("me")
  await bob.rpc("team/accept", { id: invites[0]?.id })
  await alice.rpc("boxes/setAccess", { id: c.box.id, members: null })
  await t.db.update(boxes).set({
    state: "ready",
    desiredState: "running",
    edgeTrusted: true,
    endpointId: "e".repeat(64),
  })
  for (const email of ["alice@example.com", "bob@example.com"])
    t.idp.users.set(email, { id: await mockSub(email), password: PASSWORD })
  return { ...c, alice, bob, bobId: user.id, app: appOf(t) }
}

/** An app: another origin, no cookies. */
function appOf(t: Awaited<ReturnType<typeof setup>>) {
  const post = (path: string, body: unknown, ip = "198.51.100.7") =>
    t.app.request(
      `${ORIGIN}${path}`,
      {
        method: "POST",
        headers: {
          origin: "capacitor://app",
          "content-type": "application/json",
          "cf-connecting-ip": ip,
        },
        body: JSON.stringify(body),
      },
      t.env,
    )
  const signIn = (login: string, password = PASSWORD, ip?: string) =>
    post("/api/signin", { login, password, device: DEVICE }, ip)
  return { post, signIn }
}

const reason = async (res: Response) => ({ status: res.status, ...((await res.json()) as object) })

describe("address and password", () => {
  test("every box of the person comes with a ticket for this device", async () => {
    const { app, box, bobId, t } = await twoPeople()
    const res = await app.signIn(" Bob@Example.com ")
    expect(res.status).toBe(200)
    expect(res.headers.get("access-control-allow-origin")).toBe("*")
    expect(res.headers.getSetCookie()).toEqual([])
    const { person, boxes: found } = CloudSignedIn.parse(await res.json())
    expect(person.name).toBe("Bob")
    expect(found).toMatchObject([
      { id: box.id, team: "Test User team", host: "alice-box.box.test.example", ready: true },
    ])
    const ticket = found[0]?.ticket ?? ""
    expect(decodeProtectedHeader(ticket).typ).toBe(DEVICE_TICKET_TYP)
    const alice = await t.db.query.users.findFirst({
      where: eq(users.email, "alice@example.com"),
    })
    const claims = decodeJwt(ticket)
    expect(claims).toMatchObject({
      aud: "alice-box.box.test.example",
      sub: alice?.id,
      member: bobId,
      memberRole: "member",
      memberEmail: "bob@example.com",
      boxId: box.id,
      device: DEVICE,
    })
    expect((claims.exp ?? 0) - (claims.iat ?? 0)).toBe(300)
  })

  test("boxes that are closed to the person are left out, others wait without a ticket", async () => {
    const { app, alice, box, t } = await twoPeople()
    await alice.rpc("boxes/setAccess", { id: box.id, members: [] })
    const bobs = CloudSignedIn.parse(await (await app.signIn("bob@example.com")).json())
    expect(bobs.boxes).toEqual([])
    await t.db.update(boxes).set({ state: "stopped" })
    const own = CloudSignedIn.parse(await (await app.signIn("alice@example.com")).json())
    expect(own.boxes).toMatchObject([{ ready: false, ticket: null }])
  })

  test("a wrong password and an unknown address look the same and take the same time", async () => {
    const slept: number[] = []
    const { app, t } = await twoPeople()
    t.opts.sleep = async (ms) => void slept.push(ms)
    const wrong = await reason(await app.signIn("alice@example.com", "nope"))
    const unknown = await reason(await app.signIn("nobody@example.com", "nope"))
    expect(wrong).toEqual(unknown)
    expect(wrong).toMatchObject({ status: 400, reason: "password" })
    t.idp.users.set("bob@example.com", { id: "x", password: null })
    expect(await reason(await app.signIn("bob@example.com", "nope"))).toEqual(wrong)
    expect(slept).toEqual([1500, 1500, 1500])
  })

  test("after ten wrong passwords the right one waits too, for unknown addresses as well", async () => {
    const { app, t } = await twoPeople()
    for (const login of ["alice@example.com", "nobody@example.com"]) {
      for (let i = 0; i < 10; i++)
        expect((await app.signIn(login, "nope", `${login}${i}`)).status).toBe(400)
      const res = await app.signIn(login)
      expect(res.headers.get("retry-after")).toBe("3600")
      expect(await reason(res)).toMatchObject({ status: 429, reason: "wait" })
    }
    // Somebody else, and the panel, go on.
    expect((await app.signIn("bob@example.com")).status).toBe(200)
    await t.signUp("alice@example.com")
    t.clock.now += 61 * 60_000
    expect((await app.signIn("alice@example.com")).status).toBe(200)
  })

  test("one address on the network gets thirty tries", async () => {
    const { app } = await twoPeople()
    for (let i = 0; i < 30; i++) await app.signIn(`user${i}@example.com`, "nope")
    expect((await app.signIn("alice@example.com")).status).toBe(429)
    expect((await app.signIn("alice@example.com", PASSWORD, "198.51.100.8")).status).toBe(200)
    for (let i = 0; i < 30; i++)
      await app.signIn(`other${i}@example.com`, "nope", `2001:db8:1:2::${i}`)
    const next = "2001:db8:1:2:ffff::"
    expect((await app.signIn("alice@example.com", PASSWORD, next)).status).toBe(429)
  })

  test("suspended people and second factors show only after the right password", async () => {
    const { app, t } = await twoPeople()
    const alice = t.idp.users.get("alice@example.com")
    const change = (over: object) =>
      t.idp.users.set("alice@example.com", { id: "", password: "", ...alice, ...over })
    change({ secondFactor: true })
    expect(await reason(await app.signIn("alice@example.com", "nope"))).toMatchObject({
      reason: "password",
    })
    expect(await reason(await app.signIn("alice@example.com"))).toMatchObject({
      status: 400,
      reason: "browser",
    })
    change({ isSuspended: true })
    expect(await reason(await app.signIn("alice@example.com"))).toMatchObject({
      status: 409,
      reason: "suspended",
    })
  })

  test("where the Worker cannot check passwords, everybody signs in with the browser", async () => {
    const t = await setup({ env: { ...env, LOGTO_M2M_APP_ID: "" } })
    expect(await reason(await appOf(t).signIn("alice@example.com"))).toMatchObject({
      status: 400,
      reason: "browser",
    })
  })

  test("somebody who is not invited goes to the browser, which says why", async () => {
    const t = await setup({ env: { ...env, INVITE_ONLY: "1", ALLOWED_EMAILS: "a@example.com" } })
    t.idp.users.set("eve@example.com", { id: "eve", password: PASSWORD })
    expect(await reason(await appOf(t).signIn("eve@example.com"))).toMatchObject({
      reason: "browser",
    })
    expect(await t.db.select().from(users)).toEqual([])
  })

  test("an outage of Logto is no wrong password, and nothing secret gets into a log", async () => {
    const { app, t } = await twoPeople()
    const logs = [spyOn(console, "error"), spyOn(console, "warn"), spyOn(console, "log")]
    t.idp.managementStatus = 500
    const res = await app.signIn("alice@example.com")
    expect(res.status).toBe(502)
    t.idp.managementStatus = null
    await app.signIn("alice@example.com", "wrong-secret")
    const printed = JSON.stringify(logs.flatMap((log) => log.mock.calls))
    for (const log of logs) log.mockRestore()
    expect(printed).toContain("logto error")
    expect(printed + JSON.stringify(await t.db.select().from(auditLog))).not.toMatch(
      /correct horse|wrong-secret|alice@example/,
    )
  })
})

describe("in the browser", () => {
  const verifier = "v".repeat(43)

  async function started() {
    const c = await twoPeople()
    const challenge = await codeChallenge(verifier)
    const res = await c.app.post("/api/signin/start", { device: DEVICE, challenge })
    const request = BrowserSignInStarted.parse(await res.json())
    const finish = (with_ = verifier) =>
      c.app.post("/api/signin/finish", { id: request.id, verifier: with_ })
    const wrongCode = request.code === "0000" ? "1111" : "0000"
    return { ...c, request, finish, wrongCode }
  }

  test("the app gets the boxes once, after somebody typed its code", async () => {
    const { bob, request, finish, box } = await started()
    expect(request.url).toBe(`${ORIGIN}/connect?id=${request.id}`)
    expect((await finish()).status).toBe(202)
    expect(await bob.rpc("connect/get", { id: request.id })).toMatchObject({
      device: { name: "iPhone", kind: "phone" },
    })
    await bob.rpc("connect/confirm", { id: request.id, code: request.code })
    expect(await bob.rpcStatus("connect/confirm", { id: request.id, code: request.code })).toBe(404)
    // Without the secret of the app the id is worth nothing.
    expect((await finish("w".repeat(43))).status).toBe(404)
    const done = CloudSignedIn.parse(await (await finish()).json())
    expect(done).toMatchObject({ person: { name: "Bob" }, boxes: [{ id: box.id, ready: true }] })
    expect(await reason(await finish())).toMatchObject({ status: 404, reason: "ticket" })
  })

  test("five wrong codes end it", async () => {
    const { bob, request, wrongCode } = await started()
    const confirm = (code: string) => bob.rpcStatus("connect/confirm", { id: request.id, code })
    for (let i = 0; i < 4; i++) expect(await confirm(wrongCode)).toBe(400)
    expect(await confirm(wrongCode)).toBe(404)
    expect(await confirm(request.code)).toBe(404)
  })

  test("it ends after ten minutes and is cleaned up", async () => {
    const { bob, request, finish, t } = await started()
    t.clock.now += 10 * 60_000
    expect((await finish()).status).toBe(404)
    expect(await bob.rpcStatus("connect/get", { id: request.id })).toBe(404)
    await t.advance(5)
    expect(await t.db.select().from(browserSignIns)).toEqual([])
  })

  test("only signed in people confirm", async () => {
    const { t, request } = await started()
    const { id, code } = request
    expect(await t.browser().rpcStatus("connect/confirm", { id, code })).toBe(401)
  })
})

describe("for every origin", () => {
  test("the server names itself, and a preflight passes only where the apps sign in", async () => {
    const t = await setup()
    const ask = (path: string, method = "GET") =>
      t.app.request(`${ORIGIN}${path}`, { method, headers: { origin: "https://x.example" } }, t.env)
    const res = await ask("/.well-known/agentbox")
    expect(await res.json()).toEqual({ v: 1, kind: "cloud", name: "Agentbox Cloud" })
    expect(res.headers.get("access-control-allow-origin")).toBe("*")
    expect((await ask("/api/signin", "OPTIONS")).status).toBe(204)
    expect((await ask("/api/rpc/me", "OPTIONS")).status).toBe(403)
    expect((await ask("/api/signin", "PUT")).status).toBe(404)
  })

  test("the edge finds the box of a host as long as it runs", async () => {
    const { t, box } = await twoPeople()
    const ask = async (host: string) =>
      (await t.app.request(`${ORIGIN}/api/edge/box?host=${host}`, {}, t.env)).json()
    const host = "alice-box.box.test.example"
    expect(await ask(host)).toEqual({ boxId: box.id, endpointId: "e".repeat(64) })
    expect(await ask("other.box.test.example")).toEqual({ error: "Not found." })
    await t.db.update(boxes).set({ desiredState: "stopped" })
    expect(await ask(host)).toEqual({ error: "Not found." })
  })
})
