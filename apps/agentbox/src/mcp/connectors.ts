import { createHmac } from "node:crypto"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import type { CatalogItem, Connection, Target } from "@workspace/contract"
import type { SecretStore } from "@workspace/infra/secrets"
import { safeEqual } from "../auth/auth"
import type { CloudGoogle } from "../cloud/google"
import { childEnv, exec } from "../exec"
import type { Kv } from "../kv"
import { log } from "../log"
import { type LoginTarget, type McpLogins, SignInMissing } from "./logins"
import { fillIn, wrapped } from "./run"
import type { WriteGate } from "./writes"

const STATUS = "connectors.status"
const RELAY_KEY = "relay.key"
export const RELAY_PATH = "/mcp"
const CLI_NAMES = { gh: "GitHub", glab: "GitLab" } as const
/** A program may have to be downloaded before it answers for the first time. */
const START_MS = 90_000
const ANSWER_MS = 20_000
const CLI_TOKEN_MS = 60_000
/** Headers of an MCP client that the service needs. Everything else stays on the box. */
const PASSED_ON = ["accept", "content-type", "last-event-id", "mcp-session-id"]
const isPassedOn = (name: string) => PASSED_ON.includes(name) || name.startsWith("mcp-")

export const mcpName = (id: string) => id.replace(/^mcp\./, "").replace(/[^a-z0-9_-]/g, "-")
export const secretRef = (id: string, env: string) =>
  `catalog.${id.replace(/^[a-z]+\./, "")}.${env.toLowerCase()}`

/** The service lets Claude Code in, but not this box: only the coding agents can have it. */
export const isAgentsOnly = ({ install }: CatalogItem) =>
  "mcp" in install && install.mcp.transport === "http" && install.mcp.only === "claude-code"

export interface Status {
  state: Exclude<Connection["state"], "checking">
  message: string | null
  tools: string[]
  /** Those that only read, as the service says. */
  reads?: string[]
  at: string
}

interface RpcCall {
  id?: number | string
  method?: string
  params?: { name?: string; arguments?: unknown }
}

/** How a program on the box starts or reaches a connector. */
export type LocalServer =
  | { url: string; token?: string }
  | { command: string; args: string[]; env: Record<string, string> }

/**
 * Everything the box itself does with a connector: it holds the keys and sign ins, passes the
 * requests of Ace and the coding agents on (`/mcp/<name>`), and asks whether a service answers.
 */
export class Connectors {
  private cliToken: { cli: string; value: string; until: number } | null = null

  constructor(
    private readonly d: {
      kv: Kv
      secrets: Pick<SecretStore, "has" | "reveal" | "set">
      logins: McpLogins
      writes: Pick<WriteGate, "ask">
      google: Pick<CloudGoogle, "offered">
      /** Whether Claude Code is signed in where only it is let in. */
      agentState: (name: string) => Promise<Omit<Status, "at">>
      home: string
      port: number
      redact: (value: string) => void
    },
  ) {}

  /** The key of the relay, made once. */
  async init() {
    if (this.d.secrets.has(RELAY_KEY)) return
    const key = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url")
    await this.d.secrets.set(RELAY_KEY, key, "token")
  }

  // ---- keys and sign ins -----------------------------------------------------------------------

  /** The first value the owner still has to enter, or null. */
  missingKey(item: CatalogItem) {
    return (
      item.env.find((v) => v.required && !this.d.secrets.has(secretRef(item.id, v.name))) ?? null
    )
  }

  private values(item: CatalogItem) {
    const refs = item.env.map((v) => [v.name, secretRef(item.id, v.name)] as const)
    return Object.fromEntries(
      refs.flatMap(([name, ref]) =>
        this.d.secrets.has(ref) ? [[name, this.d.secrets.reveal(ref)]] : [],
      ),
    )
  }

  /** Token of a signed in CLI. It is read again every minute, so a new sign in counts soon. */
  private async tokenOf(cli: "gh" | "glab") {
    if (this.cliToken?.cli === cli && this.cliToken.until > Date.now()) return this.cliToken.value
    const r = await exec([cli, "auth", "token"], { env: { HOME: this.d.home }, timeoutMs: 15_000 })
    const value = r.stdout.trim()
    if (r.code !== 0 || !value) throw new SignInMissing(`Sign in to ${CLI_NAMES[cli]} first.`)
    this.d.redact(value)
    this.cliToken = { cli, value, until: Date.now() + CLI_TOKEN_MS }
    return value
  }

  loginTarget(item: CatalogItem): LoginTarget | null {
    if (!("mcp" in item.install) || item.install.mcp.transport !== "http") return null
    const { url, oauth, google } = item.install.mcp
    const values = this.values(item)
    const fill = (s = "") => s.replace(/\$\{(\w+)\}/g, (_, name: string) => values[name] ?? "")
    const client_id = fill(oauth?.client_id)
    return {
      name: mcpName(item.id),
      url: fill(url),
      ...(client_id && { client: { client_id, client_secret: fill(oauth?.client_secret) } }),
      ...(!client_id && google && this.d.google.offered() && { google }),
      ...(oauth?.scopes && { scopes: oauth.scopes }),
    }
  }

  // ---- passing on ------------------------------------------------------------------------------

  /** Sends a request to a hosted service with the owner's key or sign in. */
  async request(item: CatalogItem, init: RequestInit): Promise<Response> {
    if (!("mcp" in item.install) || item.install.mcp.transport !== "http")
      throw new Error("Not a hosted service")
    const target = this.loginTarget(item) as LoginTarget
    const headers = new Headers(init.headers)
    const values = this.values(item)
    for (const [name, template] of Object.entries(item.install.mcp.headers ?? {})) {
      const cli = template.match(/\$\{(gh|glab)\.token\}/)?.[1] as "gh" | "glab" | undefined
      const token = cli ? await this.tokenOf(cli) : ""
      const value = template
        .replace(/\$\{(gh|glab)\.token\}/g, token)
        .replace(/\$\{(\w+)\}/g, (_, key: string) => values[key] ?? "")
      if (value) headers.set(name, value)
    }
    // A redirect could carry a key to another address.
    const send = () => fetch(target.url, { ...init, headers, redirect: "error" })
    const token = this.d.logins.token(target.name)
    if (token) headers.set("authorization", `Bearer ${token}`)
    const res = await send()
    if (res.status !== 401 || !token) return res
    await res.body?.cancel()
    headers.set("authorization", `Bearer ${await this.d.logins.refresh(target, token)}`)
    return send()
  }

  /** Token of the relay for one kind of caller, so that the box knows who asks. */
  relayToken(target: Target) {
    const mac = createHmac("sha256", this.d.secrets.reveal(RELAY_KEY)).update(target)
    return `${target}.${mac.digest("base64url")}`
  }

  caller(authorization: string | undefined): Target | null {
    const token = authorization?.match(/^Bearer (.+)$/)?.[1] ?? ""
    const target = token.slice(0, token.lastIndexOf(".")) as Target
    return target && safeEqual(token, this.relayToken(target)) ? target : null
  }

  async relay(item: CatalogItem, target: Target, req: Request): Promise<Response> {
    const headers = new Headers()
    req.headers.forEach((value, name) => {
      if (isPassedOn(name)) headers.set(name, value)
    })
    const body = req.method === "POST" ? await req.text() : undefined
    try {
      const refused = body && (await this.askBeforeWriting(item, target, body, req.signal))
      if (refused) return refused
      const res = await this.request(item, {
        method: req.method,
        headers,
        body,
        signal: req.signal,
      })
      // The caller must not start a sign in of its own: that is the box's job.
      if (res.status === 401) {
        await res.body?.cancel()
        throw new SignInMissing("Sign in again.")
      }
      const out = new Headers()
      res.headers.forEach((value, name) => {
        if (isPassedOn(name) || name === "cache-control") out.set(name, value)
      })
      return new Response(res.body, { status: res.status, headers: out })
    } catch (err) {
      if (req.signal.aborted) return new Response(null, { status: 499 })
      const login = err instanceof SignInMissing
      if (login) this.setStatus(item.id, { state: "login", message: null, tools: [] })
      log.warn({ connector: item.id, login }, "connector did not answer")
      const text = login
        ? `${item.name} is not signed in. The owner connects it under Apps and services.`
        : `${item.name} does not answer.`
      return new Response(text, { status: login ? 503 : 502 })
    }
  }

  /** At Google every writing call needs the owner's yes. Returns the answer in place of the service's. */
  private async askBeforeWriting(
    item: CatalogItem,
    target: Target,
    body: string,
    signal: AbortSignal,
  ) {
    if (!("mcp" in item.install) || item.install.mcp.transport !== "http") return null
    if (!item.install.mcp.google) return null
    const message = JSON.parse(body) as RpcCall | RpcCall[]
    if (Array.isArray(message)) return new Response("Send one message at a time.", { status: 400 })
    if (message.method !== "tools/call") return null
    const { name: tool = "", arguments: args = {} } = message.params ?? {}
    // What the service does not call reading counts as writing.
    if (this.status(item.id)?.reads?.includes(tool)) return null
    const answer = await this.d.writes.ask(
      { id: item.id, name: item.name, target, tool, args },
      signal,
    )
    if (answer === "yes") return null
    const text =
      answer === "no"
        ? "The owner said no to this. Do not try it again unless they ask for it."
        : "Not done yet: the owner has to confirm this in Agentbox and has been asked. Tell them, and once they have confirmed it, make the same call with the same values again."
    const result = { content: [{ type: "text", text }], isError: true }
    return Response.json({ jsonrpc: "2.0", id: message.id, result })
  }

  /** What a program on the box writes into its config. It never holds a key of the owner. */
  server(item: CatalogItem, target: Target): LocalServer | null {
    if (!("mcp" in item.install)) return null
    const m = item.install.mcp
    if (isAgentsOnly(item)) return target === "agents" && "url" in m ? { url: m.url } : null
    if (m.transport === "http") {
      const url = `http://127.0.0.1:${this.d.port}${RELAY_PATH}/${mcpName(item.id)}`
      return { url, token: this.relayToken(target) }
    }
    if (!item.env.length) return { command: m.command, args: m.args, env: m.env ?? {} }
    const refs = Object.fromEntries(item.env.map((v) => [v.name, secretRef(item.id, v.name)]))
    return { ...wrapped(m, refs), env: {} }
  }

  // ---- does it answer? -------------------------------------------------------------------------

  private all() {
    return this.d.kv.get<Record<string, Status>>(STATUS) ?? {}
  }

  status(id: string) {
    return this.all()[id] ?? null
  }

  setStatus(id: string, status: Omit<Status, "at"> | null) {
    const { [id]: _old, ...rest } = this.all()
    const now = new Date().toISOString()
    this.d.kv.set(STATUS, status ? { ...rest, [id]: { ...status, at: now } } : rest)
  }

  /** Asks the service what it offers. Only an answer to that counts as connected. */
  async check(item: CatalogItem): Promise<Status> {
    const status = await this.ask(item)
    this.setStatus(item.id, status)
    return { ...status, at: new Date().toISOString() }
  }

  private async ask(item: CatalogItem): Promise<Omit<Status, "at">> {
    if (!("mcp" in item.install)) throw new Error(`${item.name} is no connector`)
    const failed = (state: Status["state"], message: string | null) => ({
      ...{ state, message },
      tools: [],
    })
    const key = this.missingKey(item)
    if (key) return failed("key", key.name)
    if (isAgentsOnly(item)) return this.d.agentState(mcpName(item.id))
    const m = item.install.mcp
    let unauthorized = false
    const values = this.values(item)
    const transport =
      m.transport === "stdio"
        ? new StdioClientTransport({ ...local(fillIn(m, values)), stderr: "ignore" })
        : new StreamableHTTPClientTransport(new URL(this.loginTarget(item)?.url ?? m.url), {
            fetch: async (_url, init) => {
              const res = await this.request(item, init ?? {})
              unauthorized ||= res.status === 401
              return res
            },
          })
    const client = new Client({ name: "Agentbox", version: "1" })
    try {
      await client.connect(transport, { timeout: m.transport === "stdio" ? START_MS : ANSWER_MS })
      const { tools } = await client.listTools(undefined, { timeout: ANSWER_MS })
      const reads = tools.filter((t) => t.annotations?.readOnlyHint === true).map((t) => t.name)
      return { state: "connected", message: null, tools: tools.map((t) => t.name), reads }
    } catch (err) {
      if (unauthorized || err instanceof SignInMissing)
        // A wrong key looks like a missing sign in, but only a new key helps.
        return item.env.some((v) => v.secret) && item.auth.type !== "oauth"
          ? failed("key", "The service does not accept this key.")
          : failed("login", null)
      let message = (err as Error).message
      for (const value of Object.values(values)) message = message.replaceAll(value, "••••")
      return failed("error", message.slice(0, 300))
    } finally {
      await client.close().catch(() => undefined)
    }
  }
}

const local = (s: { command: string; args: string[]; env: Record<string, string> }) => ({
  ...s,
  env: childEnv(s.env),
})
