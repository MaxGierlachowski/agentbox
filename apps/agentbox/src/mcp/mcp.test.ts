// biome-ignore-all lint/suspicious/noTemplateCurlyInString: catalog values hold ${NAME} references
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test"
import { tmpdir } from "node:os"
import type { CatalogItem } from "@workspace/contract"
import { openDb } from "@workspace/infra/db"
import { FlowRegistry } from "../flows/flows"
import { Kv } from "../kv"
import { Connectors } from "./connectors"
import { CALLBACK_PATH, McpLogins } from "./logins"
import { fillIn, wrapped } from "./run"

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
      : { tools: [{ name: "search", inputSchema: { type: "object" } }] }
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
  logins = new McpLogins({ secrets: store, flows, redact, onSignedIn: () => {} })
  const kv = new Kv(openDb(":memory:"))
  connectors = new Connectors({ kv, secrets: store, logins, home: tmpdir(), port: 7777, redact })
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
  const answers = await Promise.all([1, 2, 3].map(() => connectors.relay(wiki(), list())))
  expect(answers.map((r) => r.status)).toEqual([200, 200, 200])
  expect(grants).toEqual(["authorization_code", "refresh_token"])
  expect(secrets.get("mcp_login.wiki")).toContain("rt-1")
})

test("a sign in the service ended shows as missing, not as broken", async () => {
  await signIn()
  accessToken = "other"
  isRefusing = true
  const res = await connectors.relay(wiki(), list())
  expect(res.status).toBe(503)
  expect(await res.text()).toContain("Apps and services")
  expect(connectors.status("mcp.wiki")?.state).toBe("login")
})

test("the relay passes on the request, not who asked", async () => {
  await signIn()
  const token = connectors.relayToken("agents")
  await connectors.relay(wiki(), list({ authorization: `Bearer ${token}`, cookie: "s=1" }))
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
