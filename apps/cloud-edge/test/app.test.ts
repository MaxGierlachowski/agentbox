import { afterAll, beforeEach, expect, test } from "bun:test"
import {
  DEVICE_TICKET_TYP,
  EDGE_DEVICE_PATH,
  EDGE_OPEN_PATH,
  OPEN_TICKET_TYP,
} from "@workspace/cloud-contract"
import { createIrohFetch } from "iroh-fetch"
import {
  decodeJwt,
  decodeProtectedHeader,
  exportJWK,
  generateKeyPair,
  importJWK,
  jwtVerify,
  SignJWT,
} from "jose"
import { type AccessCheck, accessCheck } from "../src/access"
import { createEdge } from "../src/app"
import type { BoxClient } from "../src/boxes"
import { deriveKeys, IDENTITY_HEADER } from "../src/keys"
import { SESSION_COOKIE } from "../src/session"

const APP = "https://app.test.example"
const DOMAIN = "box.test.example"
const HOST = `ada.${DOMAIN}`
const ENDPOINT = "e".repeat(64)

const control = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true })
const keys = deriveKeys("test-only-secret-".repeat(4))
const cfg = {
  PORT: 0,
  APP_URL: APP,
  BOX_DOMAIN: DOMAIN,
  CONTROL_PLANE_PUBLIC_KEY: (await exportJWK(control.publicKey)).x as string,
  EDGE_SECRET: "unused",
}

let seen: { path: string; init: RequestInit & { headers: Headers } }[] = []
let failures = 0
const sockets: { path: string; headers: Headers }[] = []

/** Stands in for the box: records requests and echoes WebSocket messages. */
const echo = Bun.serve({
  port: 0,
  fetch: (req, server) => (server.upgrade(req) ? undefined : new Response("no")),
  websocket: { message: (ws, message) => void ws.send(message) },
})
const box: BoxClient = {
  fetch: async (path, init) => {
    seen.push({ path: String(path), init: init as RequestInit & { headers: Headers } })
    if (failures-- > 0) throw new Error("connection lost")
    const headers = new Headers({ "x-from": "box" })
    headers.append("set-cookie", `theme=dark; Path=/; Domain=.${DOMAIN}; Secure`)
    headers.append("set-cookie", `${SESSION_COOKIE}=stolen; Path=/`)
    return new Response("hello", { headers })
  },
  websocket: (path, options) => {
    sockets.push({ path: String(path), headers: options?.headers as Headers })
    return new WebSocket(`ws://localhost:${echo.port}`)
  },
}
const edge = createEdge(cfg, keys, async () => box)
const server = Bun.serve({ port: 0, ...edge })
afterAll(() => Promise.all([server.stop(true), echo.stop(true)]))
beforeEach(() => {
  seen = []
  failures = 0
})

async function ticket(
  over: Record<string, unknown> = {},
  typ = OPEN_TICKET_TYP,
  key = control.privateKey,
) {
  const now = Math.floor(Date.now() / 1000)
  return new SignJWT({
    iss: APP,
    aud: HOST,
    sub: "usr_1",
    iat: now,
    exp: now + 60,
    jti: crypto.randomUUID(),
    boxId: "box_1",
    endpointId: ENDPOINT,
    path: "/onboarding",
    ...over,
  })
    .setProtectedHeader({ alg: "EdDSA", typ })
    .sign(key)
}

const get = (path: string, headers: Record<string, string> = {}, init: RequestInit = {}) =>
  fetch(`http://localhost:${server.port}${path}`, {
    redirect: "manual",
    ...init,
    headers: { host: HOST, ...headers },
  })

async function signedIn(over: Record<string, unknown> = {}) {
  const res = await get(`${EDGE_OPEN_PATH}?ticket=${await ticket(over)}`)
  return { cookie: (res.headers.get("set-cookie") ?? "").split(";")[0] as string }
}

test("a ticket signs in once and lands on its path", async () => {
  const path = `${EDGE_OPEN_PATH}?ticket=${await ticket()}`
  const first = await get(path)
  expect(first.status).toBe(303)
  expect(first.headers.get("location")).toBe("/onboarding")
  expect(first.headers.get("set-cookie")).toMatch(
    /^__Host-agentbox_edge=.+; Path=\/; Max-Age=43200; HttpOnly; Secure; SameSite=Lax$/,
  )
  const again = await get(path)
  expect(again.headers.get("location")).toBe(`${APP}/boxes`)
  expect(again.headers.get("set-cookie")).toBeNull()
})

test("foreign, stale and forged tickets are refused", async () => {
  const now = Math.floor(Date.now() / 1000)
  const bad = [
    ticket({ aud: `eve.${DOMAIN}` }),
    ticket({ iss: "https://evil.example" }),
    ticket({ iat: now - 600, exp: now - 540 }),
    ticket({ iat: now - 600, exp: now + 600 }),
    ticket({ endpointId: "nope" }),
    ticket({ path: "https://evil.example" }),
    ticket({}, "JWT"),
    ticket({}, OPEN_TICKET_TYP, (await generateKeyPair("EdDSA")).privateKey),
  ]
  for (const t of await Promise.all(bad)) {
    const res = await get(`${EDGE_OPEN_PATH}?ticket=${t}`)
    expect(res.headers.get("set-cookie")).toBeNull()
  }
})

test("a request carries the user's signed identity and nothing the client made up", async () => {
  const { cookie } = await signedIn()
  const res = await get("/hermes/?a=1", {
    cookie: `${cookie}; theme=dark`,
    "x-agentbox-via": "local",
    "x-agentbox-user": "root",
    "x-iroh-remote-id": "f".repeat(64),
    [IDENTITY_HEADER]: "made-up",
  })
  expect(await res.text()).toBe("hello")
  const { path, init } = seen[0] as (typeof seen)[0]
  expect(path).toBe("/hermes/?a=1")
  expect(init.headers.get("cookie")).toBe("theme=dark")
  for (const name of ["x-agentbox-via", "x-agentbox-user", "x-iroh-remote-id", "host"])
    expect(init.headers.get(name)).toBeNull()

  const token = init.headers.get(IDENTITY_HEADER) ?? ""
  const key = await importJWK({ kty: "OKP", crv: "Ed25519", x: keys.publicKey }, "EdDSA")
  const { payload } = await jwtVerify(token, key, { audience: "box_1", typ: "edge-identity" })
  expect(payload.sub).toBe("usr_1")
  expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBe(60)
  expect(decodeProtectedHeader(token).alg).toBe("EdDSA")
})

test("the box learns which team member is asking", async () => {
  const zoe = { member: "usr_2", memberName: "Zoë" }
  const more = { memberRole: "admin", memberEmail: "zoe@example.com" }
  await get("/", await signedIn({ ...zoe, ...more }))
  const token = seen[0]?.init.headers.get(IDENTITY_HEADER) ?? ""
  expect(decodeJwt(token)).toMatchObject({ sub: "usr_1", ...zoe, ...more })
  expect(Math.abs((decodeJwt(token).openedAt as number) - Date.now() / 1000)).toBeLessThan(5)

  // A control plane from before the roles.
  await get("/", await signedIn(zoe))
  const older = decodeJwt(seen[1]?.init.headers.get(IDENTITY_HEADER) ?? "")
  expect(older).toMatchObject(zoe)
  expect(older).not.toHaveProperty("memberRole")
})

test("the box's cookies stay on its own host and cannot replace the session", async () => {
  const res = await get("/", await signedIn())
  expect(res.headers.getSetCookie()).toEqual(["theme=dark; Path=/; Secure"])
})

test("without a session for this very host nothing reaches the box", async () => {
  const { cookie } = await signedIn()
  expect((await get("/api/x")).status).toBe(401)
  expect((await get("/api/x", { cookie, host: `eve.${DOMAIN}` })).status).toBe(401)
  const page = await get("/hermes/", { accept: "text/html" })
  expect(page.headers.get("location")).toBe(`${APP}/boxes`)
  expect((await get("/", { host: "other.example" })).status).toBe(404)
  expect(seen).toHaveLength(0)
})

test("other sites, sibling boxes included, cannot use the session", async () => {
  const auth = await signedIn()
  const post = (origin?: string) =>
    get("/api/x", { ...auth, ...(origin ? { origin } : {}) }, { method: "POST", body: "{}" })
  expect((await post(`https://eve.${DOMAIN}`)).status).toBe(403)
  expect((await post()).status).toBe(403)
  expect((await post(`https://${HOST}`)).status).toBe(200)
  const sibling = { ...auth, "sec-fetch-site": "same-site" }
  expect((await get("/x.js", { ...sibling, "sec-fetch-dest": "script" })).status).toBe(403)
  expect((await get("/", { ...sibling, "sec-fetch-dest": "iframe" })).status).toBe(403)
  expect((await get("/", { ...sibling, "sec-fetch-dest": "document" })).status).toBe(200)
  // A page load repeated by the app's service worker, unlike a fetch from another page.
  const empty = { ...sibling, "sec-fetch-dest": "empty" }
  const viaWorker = await get("/hermes/", { ...empty, "sec-fetch-mode": "navigate" })
  expect(viaWorker.status).toBe(200)
  expect(viaWorker.headers.get("x-frame-options")).toBe("SAMEORIGIN")
  expect((await get("/api/x", { ...empty, "sec-fetch-mode": "cors" })).status).toBe(403)
})

test("a read is repeated once after a lost connection, a write is not", async () => {
  const auth = await signedIn()
  failures = 1
  expect((await get("/", auth)).status).toBe(200)
  failures = 1
  const write = await get("/", { ...auth, origin: `https://${HOST}` }, { method: "POST" })
  expect(write.status).toBe(502)
  expect(seen).toHaveLength(3)
})

test("signing out on the box ends the edge session", async () => {
  const headers = { ...(await signedIn()), origin: `https://${HOST}` }
  const res = await get("/auth/logout", headers, { method: "POST" })
  expect(res.headers.getSetCookie().at(-1)).toContain(`${SESSION_COOKIE}=; Path=/; Max-Age=0`)
})

test("WebSockets pass both ways, only from the box's own pages", async () => {
  const { cookie } = await signedIn()
  const connect = (origin: string) =>
    new WebSocket(`ws://localhost:${server.port}/browser/websockify`, {
      headers: { host: HOST, cookie, origin },
    } as never)
  const answer = await new Promise((resolve, reject) => {
    const ws = connect(`https://${HOST}`)
    ws.onopen = () => ws.send("ping")
    ws.onmessage = (e) => resolve(e.data)
    ws.onerror = reject
  })
  expect(answer).toBe("ping")
  expect(sockets[0]?.path).toBe("/browser/websockify")
  expect(sockets[0]?.headers.get(IDENTITY_HEADER)).toBeTruthy()

  const closed = await new Promise((resolve) => {
    const ws = connect(`https://eve.${DOMAIN}`)
    ws.onopen = () => resolve("open")
    ws.onerror = () => resolve("refused")
  })
  expect(closed).toBe("refused")
  expect(sockets).toHaveLength(1)
})

test("the edge's own host tells which iroh identity a box has to trust", async () => {
  const res = await get("/boxes/box_1/identity", { host: DOMAIN })
  const { endpointId } = (await res.json()) as { endpointId: string }
  expect(endpointId).toMatch(/^[0-9a-f]{64}$/)
  expect(keys.irohEndpointId("box_2")).not.toBe(endpointId)
  expect((await get("/anything", { host: DOMAIN })).status).toBe(404)
  // The derived id is the one iroh really uses for the derived key.
  const iroh = await createIrohFetch({
    endpointId,
    secretKey: keys.irohSecret("box_1"),
    connect: false,
  })
  expect(iroh.endpointId).toBe(endpointId)
  await iroh.close()
})

const DEVICE = { irohId: "d".repeat(64), name: "iPhone", kind: "phone" }
const SIGNED_IN = {
  person: { id: "p1", name: "Ada" },
  box: { name: "ada", endpointId: ENDPOINT, base: "/hermes", relay: null },
}

/** An edge whose box answers `reply`, asked by an app from another origin. */
function deviceEdge(reply: () => Response, may: boolean | AccessCheck = true) {
  const calls: { path: string; init: RequestInit & { headers: Record<string, string> } }[] = []
  const client = {
    ...box,
    fetch: async (path: string, init: RequestInit) => {
      calls.push({ path, init: init as (typeof calls)[0]["init"] })
      return reply()
    },
  } as BoxClient
  const known = async (host: string) =>
    host === HOST ? { boxId: "box_1", endpointId: ENDPOINT } : null
  const { fetch: handle } = createEdge(
    cfg,
    keys,
    async () => client,
    typeof may === "boolean" ? async () => may : may,
    known,
  )
  const ask = (path: string, body?: unknown, host = HOST) =>
    handle(
      new Request(`https://${host}${path}`, {
        method: body ? "POST" : "GET",
        headers: { host, origin: "https://elsewhere.example", cookie: "a=b" },
        body: body ? JSON.stringify(body) : undefined,
      }),
      server as never,
    ) as Promise<Response>
  return { ask, calls, handle }
}
const deviceTicket = (over: Record<string, unknown> = {}, typ = DEVICE_TICKET_TYP) =>
  ticket({ device: DEVICE, member: "usr_2", memberEmail: "bob@example.com", ...over }, typ)

test("a device ticket adds exactly this device as this person, once", async () => {
  const { ask, calls } = deviceEdge(() => Response.json({ json: SIGNED_IN }))
  const token = await deviceTicket()
  const res = await ask(EDGE_DEVICE_PATH, { ticket: token })
  expect(await res.json()).toEqual(SIGNED_IN)
  expect(res.headers.get("access-control-allow-origin")).toBe("*")
  expect(res.headers.get("set-cookie")).toBeNull()
  expect(calls[0]?.path).toBe("/api/rpc/devices/add")
  expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ json: DEVICE })
  expect(decodeJwt(calls[0]?.init.headers[IDENTITY_HEADER] ?? "")).toMatchObject({
    sub: "usr_1",
    member: "usr_2",
    memberEmail: "bob@example.com",
  })
  expect((await ask(EDGE_DEVICE_PATH, { ticket: token })).status).toBe(404)
  expect(calls).toHaveLength(1)
})

test("wrong tickets and people without access add nothing", async () => {
  const { ask, calls } = deviceEdge(() => Response.json({ json: SIGNED_IN }))
  const now = Math.floor(Date.now() / 1000)
  const bad = [
    deviceTicket({ aud: `eve.${DOMAIN}` }),
    deviceTicket({ iat: now - 400, exp: now - 100 }),
    deviceTicket({ device: undefined }),
    deviceTicket({ path: "/" }, OPEN_TICKET_TYP),
  ]
  for (const token of await Promise.all(bad)) {
    const res = await ask(EDGE_DEVICE_PATH, { ticket: token })
    expect(res.status).toBe(404)
    expect(await res.json()).toMatchObject({ reason: "ticket" })
  }
  const removed = deviceEdge(() => Response.json({ json: SIGNED_IN }), false)
  expect((await removed.ask(EDGE_DEVICE_PATH, { ticket: await deviceTicket() })).status).toBe(404)
  expect([...calls, ...removed.calls]).toEqual([])
  // Nor does a device ticket open the box in a browser.
  const opened = await get(`${EDGE_OPEN_PATH}?ticket=${await deviceTicket({ path: "/" })}`)
  expect(opened.headers.get("set-cookie")).toBeNull()
})

test("somebody removed a moment ago adds no device", async () => {
  let status = 200
  const mayOpen = accessCheck(APP, async () => new Response(null, { status }))
  const { ask, calls } = deviceEdge(() => Response.json({ json: SIGNED_IN }), mayOpen)
  expect((await ask(EDGE_DEVICE_PATH, { ticket: await deviceTicket() })).status).toBe(200)
  status = 403
  expect((await ask(EDGE_DEVICE_PATH, { ticket: await deviceTicket() })).status).toBe(404)
  expect(calls).toHaveLength(1)
})

test("refusals of the box pass, a box from before this needs an update", async () => {
  const cases = [
    [409, { json: { code: "other_person", message: "Belongs to Ada." } }, 409, "other_person"],
    [409, { json: { code: "suspended", message: "Suspended." } }, 409, "suspended"],
    [404, { json: { code: "NOT_FOUND" } }, 409, "update"],
    [401, { json: { code: "UNAUTHORIZED" } }, 502, undefined],
  ] as const
  for (const [status, body, expected, reason] of cases) {
    const { ask } = deviceEdge(() => Response.json(body, { status }))
    const res = await ask(EDGE_DEVICE_PATH, { ticket: await deviceTicket() })
    expect(res.status).toBe(expected)
    expect(((await res.json()) as { reason?: string }).reason).toBe(reason)
  }
})

test("a password goes through to the box without a session, and nothing else does", async () => {
  const { ask, calls, handle } = deviceEdge(() => Response.json(SIGNED_IN))
  const input = { login: "eve", password: "secret", device: DEVICE }
  expect(await (await ask("/api/signin", input)).json()).toEqual(SIGNED_IN)
  expect(calls[0]?.init.headers).toEqual({ "content-type": "application/json" })
  expect(JSON.parse(String(calls[0]?.init.body))).toEqual(input)
  expect((await ask("/api/signin", input, `none.${DOMAIN}`)).status).toBe(404)
  expect((await ask("/api/rpc/devices/add", input)).status).toBe(401)
  expect(calls).toHaveLength(1)

  for (let i = 1; i < 30; i++) await ask("/api/signin", input)
  const res = await ask("/api/signin", input)
  expect(res.status).toBe(429)
  expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0)
  expect(calls).toHaveLength(30)

  // Whoever has a whole IPv6 network has no more tries than others.
  const statuses: number[] = []
  for (let i = 0; i < 31; i++) {
    const headers = { host: HOST, "x-forwarded-for": `2001:db8:1:2::${i}` }
    const url = `https://${HOST}/api/signin`
    const req = new Request(url, { method: "POST", headers, body: JSON.stringify(input) })
    statuses.push((await handle(req, server as never))?.status ?? 0)
  }
  expect([statuses[29], statuses[30]]).toEqual([200, 429])
})

test("what the box answers never signs an app out", async () => {
  const wrong = { error: "Wrong.", reason: "password" }
  const refused = deviceEdge(() =>
    Response.json(wrong, { status: 400, headers: { "retry-after": "7", "set-cookie": "a=b" } }),
  )
  const res = await refused.ask("/api/signin", {})
  expect(await res.json()).toEqual(wrong)
  expect(res.headers.get("retry-after")).toBe("7")
  expect(res.headers.get("set-cookie")).toBeNull()
  const old = deviceEdge(() => new Response("<html>", { status: 401 }))
  expect(await (await old.ask("/api/signin", {})).json()).toMatchObject({ reason: "update" })
  expect((await old.ask("/.well-known/agentbox")).status).toBe(409)
  const server = { v: 1, kind: "box", name: "Ada" }
  const box = deviceEdge(() => Response.json(server))
  expect(await (await box.ask("/.well-known/agentbox")).json()).toEqual(server)
})

test("a large body is refused before it is read, also without a length", async () => {
  const { handle } = deviceEdge(() => Response.json(SIGNED_IN))
  let sent = 0
  const endless = new ReadableStream({
    pull: (to) => {
      sent += 1024
      to.enqueue(new Uint8Array(1024))
      if (sent > 1024 * 1024) to.close()
    },
  })
  const url = `https://${HOST}/api/signin`
  const req = new Request(url, { method: "POST", headers: { host: HOST }, body: endless })
  expect((await handle(req, server as never))?.status).toBe(413)
  expect(sent).toBeLessThan(64 * 1024)
})
