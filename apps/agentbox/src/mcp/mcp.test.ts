// biome-ignore-all lint/suspicious/noTemplateCurlyInString: catalog values hold ${NAME} references
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test"
import { tmpdir } from "node:os"
import type { CatalogItem, WriteRequest } from "@workspace/contract"
import { openDb } from "@workspace/infra/db"
import { CloudGoogle } from "../cloud/google"
import { FlowRegistry } from "../flows/flows"
import { Kv } from "../kv"
import { Connectors } from "./connectors"
import { CALLBACK_PATH, McpLogins } from "./logins"
import { fillIn, wrapped } from "./run"
import { WriteGate } from "./writes"

/** A hosted service with a sign in: one access token counts at a time. */
let service: ReturnType<typeof Bun.serve>
let accessToken: string
let isRefusing: boolean
let seen: Headers[]
let grants: string[]
let clientName: string

const answer = async (req: Request) => {
  const { id, method } = (await req.json()) as { id?: number; method: string }
  if (id === undefined) return new Response(null, { status: 202 })
  const result =
    method === "initialize"
      ? {
          protocolVersion: "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "s", version: "1" },
        }
      : method === "tools/call"
        ? { content: [{ type: "text", text: "written" }] }
        : {
            tools: [
              {
                ...{ name: "search", inputSchema: { type: "object" } },
                annotations: { readOnlyHint: true },
              },
            ],
          }
  return Response.json({ jsonrpc: "2.0", id, result })
}

beforeAll(() => {
  service = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const { origin, pathname } = new URL(req.url)
      if (pathname.startsWith("/.well-known/oauth-protected-resource"))
        return Response.json({ resource: `${origin}/mcp`, authorization_servers: [origin] })
      if (pathname.startsWith("/.well-known/oauth-authorization-server"))
        return Response.json({
          issuer: origin,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
          registration_endpoint: `${origin}/register`,
          response_types_supported: ["code"],
          code_challenge_methods_supported: ["S256"],
        })
      if (pathname === "/register") {
        const client = (await req.json()) as { client_name: string }
        clientName = client.client_name
        return Response.json({ ...client, client_id: "box" }, { status: 201 })
      }
      if (pathname === "/token") {
        const form = new URLSearchParams(await req.text())
        grants.push(form.get("grant_type") ?? "")
        if (isRefusing) return Response.json({ error: "invalid_grant" }, { status: 400 })
        accessToken = `at-${grants.length}`
        const refresh = grants.length === 1 ? { refresh_token: "rt-1" } : {}
        return Response.json({ access_token: accessToken, token_type: "Bearer", ...refresh })
      }
      if (pathname !== "/mcp" && pathname !== "/key") return new Response(null, { status: 404 })
      seen.push(req.headers)
      const isAllowed =
        pathname === "/key"
          ? req.headers.get("x-key") === "right"
          : req.headers.get("authorization") === `Bearer ${accessToken}`
      if (!isAllowed) return new Response(null, { status: 401 })
      return req.method === "POST" ? answer(req) : new Response(null, { status: 405 })
    },
  })
})
afterAll(() => service.stop(true))

let secrets: Map<string, string>
let logins: McpLogins
let connectors: Connectors
let flows: FlowRegistry
let hidden: string[]
let google: CloudGoogle
let cloud: { path: string; body: string }[]
let cloudAnswers: (path: string) => Response
let writes: WriteGate
let asked: WriteRequest[]

const item = (name: string, path: string, extra: object = {}) =>
  ({
    ...{ id: `mcp.${name}`, kind: "mcp", name, env: [], auth: { type: "oauth" } },
    install: { mcp: { transport: "http", url: `http://127.0.0.1:${service.port}${path}` } },
    ...extra,
  }) as unknown as CatalogItem

beforeEach(async () => {
  accessToken = "none"
  isRefusing = false
  seen = []
  grants = []
  hidden = []
  secrets = new Map()
  flows = new FlowRegistry()
  const store = {
    has: (k: string) => secrets.has(k),
    reveal: (k: string) => secrets.get(k) as string,
    set: async (k: string, v: string) => void secrets.set(k, v),
    delete: async (k: string) => secrets.delete(k),
  } as never
  const redact = (value: string) => void hidden.push(value)
  const kv = new Kv(openDb(":memory:"))
  cloud = []
  const callback = { url: "https://cloud.test/api/box/callback", token: "box-token" }
  const askCloud = async (url: string | URL | Request, init?: RequestInit) => {
    const path = String(url)
    cloud.push({ path, body: String(init?.body) })
    return cloudAnswers(path)
  }
  google = new CloudGoogle({ kv, boxId: "box_1", callback, fetch: askCloud as typeof fetch })
  asked = []
  writes = new WriteGate({ notify: (r) => void asked.push(r), holdMs: 60 })
  logins = new McpLogins({
    ...{ secrets: store, flows, redact, google, collectEveryMs: 5 },
    onSignedIn: () => {},
  })
  connectors = new Connectors({
    ...{ kv, secrets: store, logins, google, writes, redact },
    ...{ home: tmpdir(), port: 7777 },
    agentState: async () => ({ state: "login", message: null, tools: [] }),
  })
  await connectors.init()
})

const wiki = () => item("wiki", "/mcp")
const signIn = async () => {
  const target = connectors.loginTarget(wiki())
  if (!target) throw new Error("no target")
  const flow = await logins.start(target, "https://box.test")
  const url = new URL(flow.url ?? "")
  await logins.finish({ state: url.searchParams.get("state") ?? "", code: "code-1" })
  return { url, flow }
}
const list = (headers: Record<string, string> = {}) =>
  new Request("http://127.0.0.1:7777/mcp/wiki", {
    method: "POST",
    headers: { accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  })

test("green only after the service answered", async () => {
  expect(await connectors.check(wiki())).toMatchObject({ state: "login" })
  const { url } = await signIn()
  expect(clientName).toBe("Agentbox")
  expect(url.searchParams.get("redirect_uri")).toBe(`https://box.test${CALLBACK_PATH}`)
  expect(url.searchParams.get("code_challenge_method")).toBe("S256")
  expect(await connectors.check(wiki())).toMatchObject({ state: "connected", tools: ["search"] })
  expect(hidden).toEqual(expect.arrayContaining(["at-1", "rt-1"]))
  await logins.forget("wiki")
  expect(await connectors.check(wiki())).toMatchObject({ state: "login" })
})

test("a sign in works once and only with the state of this box", async () => {
  await expect(logins.finish({ state: "guessed", code: "x" })).rejects.toThrow("over")
  const { url } = await signIn()
  const state = url.searchParams.get("state") ?? ""
  await expect(logins.finish({ state, code: "code-1" })).rejects.toThrow("over")
  expect(grants).toHaveLength(1)
})

test("saying no at the service keeps the old sign in", async () => {
  await signIn()
  const target = connectors.loginTarget(wiki())
  if (!target) throw new Error("no target")
  const flow = await logins.start(target, "https://box.test")
  const state = new URL(flow.url ?? "").searchParams.get("state") ?? ""
  await expect(logins.finish({ state, error: "access_denied" })).rejects.toThrow("not allow")
  expect(logins.has("wiki")).toBe(true)
})

test("an old token is renewed once for everybody, and the refresh token stays", async () => {
  await signIn()
  accessToken = "other"
  const answers = await Promise.all([1, 2, 3].map(() => connectors.relay(wiki(), "ace", list())))
  expect(answers.map((r) => r.status)).toEqual([200, 200, 200])
  expect(grants).toEqual(["authorization_code", "refresh_token"])
  expect(secrets.get("mcp_login.wiki")).toContain("rt-1")
  // Who hears late that the old one is refused does not renew again.
  expect(await logins.refresh(connectors.loginTarget(wiki())!, "at-1")).toBe("at-2")
  expect(grants).toHaveLength(2)
})

test("a sign in the service ended shows as missing, not as broken", async () => {
  await signIn()
  accessToken = "other"
  isRefusing = true
  const res = await connectors.relay(wiki(), "ace", list())
  expect(res.status).toBe(503)
  expect(await res.text()).toContain("Apps and services")
  expect(connectors.status("mcp.wiki")?.state).toBe("login")
})

test("the relay passes on the request, not who asked", async () => {
  await signIn()
  const token = connectors.relayToken("agents")
  await connectors.relay(wiki(), "ace", list({ authorization: `Bearer ${token}`, cookie: "s=1" }))
  const last = seen.at(-1)
  expect(last?.get("authorization")).toBe("Bearer at-1")
  expect(last?.get("cookie")).toBeNull()
})

test("the relay knows its callers by their token", () => {
  const token = connectors.relayToken("profile:work")
  expect(connectors.caller(`Bearer ${token}`)).toBe("profile:work")
  expect(connectors.caller(`Bearer ${token.replace("profile:work", "ace")}`)).toBeNull()
  expect(connectors.caller("Bearer ace.x")).toBeNull()
  expect(connectors.caller(undefined)).toBeNull()
})

test("a wrong key asks for the key", async () => {
  const env = [{ name: "KEY", secret: true, required: true }]
  const url = `http://127.0.0.1:${service.port}/key`
  const install = { mcp: { transport: "http", url, headers: { "x-key": "${KEY}" } } }
  const keyed = item("keyed", "/key", { env, auth: { type: "api_key" }, install })
  expect(await connectors.check(keyed)).toMatchObject({ state: "key", message: "KEY" })
  secrets.set("catalog.keyed.key", "wrong")
  expect((await connectors.check(keyed)).state).toBe("key")
  secrets.set("catalog.keyed.key", "right")
  expect((await connectors.check(keyed)).state).toBe("connected")
})

test("a local program gets its key at the start, the config only names it", () => {
  const server = { transport: "stdio" as const, command: "npx", args: ["-y", "x@1", "--k=${KEY}"] }
  expect(JSON.stringify(wrapped(server, { KEY: "catalog.x.key" }))).toContain("catalog.x.key")
  expect(fillIn(server, { KEY: "v" })).toMatchObject({ args: ["-y", "x@1", "--k=v"] })
})

test("a program that does not start is an error with a reason", async () => {
  const install = { mcp: { transport: "stdio", command: "/does/not/exist", args: [] } }
  const status = await connectors.check(item("gone", "", { install }))
  expect(status.state).toBe("error")
  expect(status.message).toBeTruthy()
})

// ---- Google ------------------------------------------------------------------------------------

const calendar = () =>
  item("google-calendar", "/mcp", {
    install: {
      mcp: {
        ...{ transport: "http", url: `http://127.0.0.1:${service.port}/mcp`, google: "calendar" },
        oauth: { client_id: "${GOOGLE_OAUTH_CLIENT_ID}" },
      },
    },
    env: [{ name: "GOOGLE_OAUTH_CLIENT_ID", secret: false, required: false }],
  })
const tokens = (access_token: string) => ({ access_token, token_type: "Bearer" })
const throughCloud = async () => {
  google.setOffered(true)
  accessToken = "at-google"
  let looks = 0
  cloudAnswers = (path) => {
    if (path.endsWith("/start"))
      return Response.json({ request_id: "goo_1", url: "https://cloud.test/connect-google" })
    if (path.endsWith("/token"))
      return ++looks < 2
        ? Response.json({ pending: true }, { status: 202 })
        : Response.json({ tokens: { ...tokens("at-google"), refresh_token: "rt-google" } })
    return Response.json({ tokens: tokens("at-google-2") })
  }
  const target = connectors.loginTarget(calendar())
  if (!target) throw new Error("no target")
  const flow = await logins.start(target, "")
  return flows.settle(flow.flowId, 2000)
}
const call = (name: string, args: object) =>
  new Request("http://127.0.0.1:7777/mcp/google-calendar", {
    method: "POST",
    headers: { accept: "application/json, text/event-stream" },
    body: JSON.stringify({
      ...{ jsonrpc: "2.0", id: 7, method: "tools/call" },
      params: { name, arguments: args },
    }),
  })
const relayed = async (req: Request) =>
  (await connectors.relay(calendar(), "ace", req)).json() as Promise<{
    result: { isError?: boolean; content: { text: string }[] }
  }>

test("Google goes through the control plane only where it is offered and the owner has no client", () => {
  expect(connectors.loginTarget(calendar())?.google).toBeUndefined()
  google.setOffered(true)
  expect(connectors.loginTarget(calendar())?.google).toBe("calendar")
  secrets.set("catalog.google-calendar.google_oauth_client_id", "own")
  expect(connectors.loginTarget(calendar())?.google).toBeUndefined()
})

test("the box collects the sign in at Google, and the control plane renews it", async () => {
  expect(await throughCloud()).toMatchObject({ state: "done" })
  expect(hidden).toEqual(expect.arrayContaining(["at-google", "rt-google"]))
  expect((await connectors.check(calendar())).state).toBe("connected")
  accessToken = "at-google-2"
  expect((await connectors.check(calendar())).state).toBe("connected")
  expect(cloud.at(-1)?.path).toBe("https://cloud.test/api/box/google/refresh")
  accessToken = "at-google-3"
  cloudAnswers = () => Response.json({ error: "expired" }, { status: 409 })
  expect((await connectors.check(calendar())).state).toBe("login")
})

test("a control plane that is down does not end the sign in", async () => {
  await throughCloud()
  accessToken = "other"
  cloudAnswers = () => new Response("down", { status: 502 })
  expect((await connectors.check(calendar())).state).toBe("error")
  expect(logins.has("google-calendar")).toBe(true)
})

test("Google forgets the box with the last service that is signed out", async () => {
  await throughCloud()
  secrets.set("mcp_login.gmail", secrets.get("mcp_login.google-calendar") as string)
  const names = ["gmail", "google-calendar"]
  const revoked = () => cloud.filter((c) => c.path.endsWith("/revoke")).length
  await logins.forget("google-calendar", names)
  expect(revoked()).toBe(0)
  await logins.forget("gmail", names)
  expect(revoked()).toBe(1)
})

test("reading goes through, writing waits for the owner and counts once", async () => {
  await throughCloud()
  await connectors.check(calendar())
  expect((await relayed(call("search", { q: "x" }))).result.isError).toBeUndefined()
  expect(asked).toEqual([])

  const event = { title: "Dentist", at: "10:00" }
  const waiting = await relayed(call("create_event", event))
  expect(waiting.result).toMatchObject({ isError: true })
  expect(asked).toMatchObject([{ name: "google-calendar", tool: "create_event", args: event }])
  // The same call again asks no second time, whatever the order of its values.
  await relayed(call("create_event", { at: "10:00", title: "Dentist" }))
  expect(asked).toHaveLength(1)

  writes.answer(writes.list()[0]?.id ?? "", true)
  expect(writes.list()).toEqual([])
  // Other values are another question.
  expect((await relayed(call("create_event", { ...event, at: "11:00" }))).result.isError).toBe(true)
  expect((await relayed(call("create_event", event))).result.content[0]?.text).toBe("written")
  expect((await relayed(call("create_event", event))).result.isError).toBe(true)
})

test("a yes while the call waits lets it through, a no ends it", async () => {
  await throughCloud()
  const first = relayed(call("create_event", { n: 1 }))
  await Bun.sleep(10)
  writes.answer(writes.list()[0]?.id ?? "", true)
  expect((await first).result.content[0]?.text).toBe("written")
  const second = relayed(call("create_event", { n: 2 }))
  await Bun.sleep(10)
  writes.answer(writes.list()[0]?.id ?? "", false)
  expect((await second).result.content[0]?.text).toContain("said no")
})

test("several messages at once cannot hide a write", async () => {
  await throughCloud()
  const req = new Request("http://127.0.0.1:7777/mcp/google-calendar", {
    method: "POST",
    body: "[]",
  })
  expect((await connectors.relay(calendar(), "ace", req)).status).toBe(400)
})
