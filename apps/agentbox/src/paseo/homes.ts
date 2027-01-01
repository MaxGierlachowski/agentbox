import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs"
import { mkdir, rm, symlink } from "node:fs/promises"
import { join } from "node:path"
import type { AgentConnections } from "@workspace/contract"
import { writeFileAtomic } from "@workspace/infra/fs"
import { exec } from "../exec"
import type { Kv } from "../kv"
import { log } from "../log"
import type { PaseoConfig } from "./accounts"
import {
  claudeAiSettings,
  connectionKey,
  isOurRule,
  isTrustHook,
  MAX_TRUSTED,
  readTrusted,
  writeTrusted,
} from "./trust"

type Json = Record<string, unknown>
type Connection = NonNullable<AgentConnections["accounts"][number]["connections"]>[number]

export { PRIVATE_TOOLS } from "./trust"

const DISABLED = "agents.connectionsOff"
const FRESH_MS = 5 * 60_000
const RETRY_MS = 30_000

/** A Claude Code directory the coding agents run in. */
interface AgentHome {
  /** Account it belongs to; null: the one agents use without an account (with an API key). */
  slug: string | null
  dir: string
  /** Claude Code's own file, which holds the user's connectors. */
  mcpFile: string
}

/** The claude.ai connections in the output of `claude mcp list`. */
export function parseConnections(output: string): Connection[] {
  return [...output.matchAll(/^claude\.ai (.+?): (.*)$/gm)].map(([, name = "", rest = ""]) => ({
    name,
    state: /Needs authentication|Not configured/.test(rest)
      ? "needs-login"
      : / - \S+ Connected/.test(rest)
        ? "connected"
        : "failed",
  }))
}

async function claudeMcpList(home: AgentHome, cwd: string) {
  const r = await exec(["claude", "mcp", "list"], {
    cwd,
    env: { HOME: cwd, CLAUDE_CONFIG_DIR: home.dir, DISABLE_AUTOUPDATER: "1" },
    timeoutMs: 90_000,
  })
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().slice(-300))
  return r.stdout
}

function readJson(file: string) {
  const text = existsSync(file) ? readFileSync(file, "utf8") : ""
  return (text.trim() ? JSON.parse(text) : {}) as Json
}

/** Changes a JSON file of Claude Code. A file that does not parse is an error and stays as it is. */
async function editJson(file: string, edit: (data: Json) => void) {
  const data = readJson(file)
  const old = JSON.stringify(data)
  edit(data)
  if (JSON.stringify(data) !== old)
    await writeFileAtomic(file, `${JSON.stringify(data, null, 2)}\n`, 0o600)
}

const isLink = (path: string) => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()

type HookEntry = { hooks?: { command?: string }[] }
const isRepoSkills = (h: { command?: string }) => h.command?.endsWith(" repo-skills") === true

/** Puts our entry for a hook event in place of the earlier one; the owner's own stay. */
function setHook(data: Json, event: string, isOurs: (e: HookEntry) => boolean, entry: Json | null) {
  const hooks = (data.hooks ?? {}) as Record<string, HookEntry[]>
  const { [event]: old = [], ...rest } = hooks
  const all = [...old.filter((e) => !isOurs(e)), ...(entry ? [entry] : [])]
  const next = all.length ? { ...rest, [event]: all } : rest
  if (Object.keys(next).length) data.hooks = next
  else delete data.hooks
}

/**
 * Gives every Claude account of the coding agents what was picked for the box: Claude Code reads
 * skills and connectors only from the directory of the account it runs on.
 */
export class AgentHomes {
  private work: Promise<void> = Promise.resolve()
  private readonly lists = new Map<string, { at: number; list: Connection[] | null }>()
  private readonly reading = new Set<string>()

  constructor(
    private readonly d: {
      home: string
      paseo: PaseoConfig
      kv: Kv
      /** Connectors the agents get, by name. */
      servers: () => Record<string, Json>
      /** Skills of the box that count in every folder, by name, and where they lie. */
      skills: () => { store: string; names: string[] }
      /** Gives each repository its own skills when an agent starts; null: all have the same. */
      startHook: () => string | null
      /** Names of the connections the owner trusts (`trust.ts`); only the owner's route writes it. */
      trustFile: string
      /** Writes the same rules for the whole box as root; missing outside a box. */
      policy?: () => Promise<unknown>
      /** Output of `claude mcp list`; replaced in tests. */
      list?: (home: AgentHome) => Promise<string>
    },
  ) {}

  private get shared() {
    return join(this.d.home, ".claude")
  }

  private homes(): AgentHome[] {
    const accounts = this.d.paseo.accounts().map(({ id, configDir }) => ({
      slug: id,
      dir: configDir,
      mcpFile: join(configDir, ".claude.json"),
    }))
    return [
      { slug: null, dir: this.shared, mcpFile: join(this.d.home, ".claude.json") },
      ...accounts,
    ]
  }

  /** Where the coding agents run: in their accounts, or without one with an API key. */
  used() {
    const accounts = this.d.paseo.accounts().map((a) => ({ name: a.label, dir: a.configDir }))
    return accounts.length ? accounts : [{ name: "", dir: null }]
  }

  /** Brings all directories up to date, one call after the other. */
  sync() {
    this.work = this.work.then(async () => {
      for (const home of this.homes())
        await this.syncHome(home).catch((err) =>
          log.warn({ dir: home.dir, err: (err as Error).message }, "coding agents not updated"),
        )
    })
    return this.work
  }

  private async syncHome(home: AgentHome) {
    await mkdir(home.dir, { recursive: true, mode: 0o700 })
    // Every item is given once, so what the owner takes away from an account stays away. The record
    // lies in the directory and goes with it when the account is removed.
    const record = join(home.dir, "agentbox.json")
    const given = readJson(record)
    const skills = await this.linkSkills(home, (given.skills ?? []) as string[])
    const servers = this.d.servers()
    const known = (given.servers ?? []) as string[]
    await editJson(home.mcpFile, (data) => {
      const own = { ...((data.mcpServers ?? {}) as Json) }
      for (const name of known) if (!servers[name]) delete own[name]
      // One that is still there follows the box, for example when its version changes.
      for (const [name, server] of Object.entries(servers))
        if (!known.includes(name) ? !own[name] : own[name]) own[name] = server
      if (data.mcpServers || Object.keys(own).length) data.mcpServers = own
    })
    await editJson(join(home.dir, "settings.json"), (data) => this.applySettings(data))
    await editJson(record, (data) => Object.assign(data, { skills, servers: Object.keys(servers) }))
  }

  /**
   * Links the box's skills, so that an update reaches every account, and the owner's own ones from
   * `~/.claude/skills`.
   */
  private async linkSkills(home: AgentHome, known: string[]) {
    const { store, names } = this.d.skills()
    const own = join(this.shared, "skills")
    const target = join(home.dir, "skills")
    const isBoxLink = (path: string) => isLink(path) && readlinkSync(path).startsWith(`${store}/`)
    const sources = new Map(names.map((name) => [name, join(store, name)]))
    if (home.dir !== this.shared && existsSync(own))
      for (const name of readdirSync(own))
        if (!name.startsWith(".") && !isBoxLink(join(own, name))) sources.set(name, join(own, name))
    await mkdir(target, { recursive: true })
    for (const name of known) {
      const link = join(target, name)
      const from = isLink(link) ? readlinkSync(link) : null
      const isOurs = from !== null && [join(store, name), join(own, name)].includes(from)
      if (isOurs && from !== sources.get(name)) {
        await rm(link)
        const next = sources.get(name)
        if (next) await symlink(next, link)
      }
    }
    for (const [name, source] of sources)
      if (!known.includes(name) && !lstatSync(join(target, name), { throwIfNoEntry: false }))
        await symlink(source, join(target, name))
    return [...sources.keys()]
  }

  /**
   * Every use of a private connection asks, also in auto mode, except for the ones the owner trusts
   * (`claudeAiSettings`). `agentbox up` and `host apply claude-rules` set the same for the whole
   * box; Claude Code skips that file for accounts whose organization manages the settings.
   */
  private applySettings(data: Json) {
    const permissions = (data.permissions ?? {}) as Json
    const ours = claudeAiSettings(this.trusted)
    const rules = { ask: [] as string[], allow: [] as string[], ...ours.permissions }
    const own = (kind: "ask" | "allow") =>
      ((permissions[kind] ?? []) as string[]).filter((rule) => !isOurRule(kind, rule))
    const ask = [...own("ask"), ...rules.ask]
    const allow = [...own("allow"), ...rules.allow]
    const { allow: _allow, ask: _ask, ...rest } = permissions
    data.permissions = {
      ...rest,
      ...(allow.length ? { allow } : {}),
      ...(ask.length ? { ask } : {}),
    }
    if (this.enabled) delete data.disableClaudeAiConnectors
    else data.disableClaudeAiConnectors = true
    const start = this.d.startHook()
    setHook(
      data,
      "SessionStart",
      (h) => h.hooks?.some(isRepoSkills) === true,
      start ? { hooks: [{ type: "command", command: start, timeout: 20 }] } : null,
    )
    setHook(data, "PreToolUse", isTrustHook, ours.hooks?.PreToolUse[0] ?? null)
  }

  // ---- private connections -------------------------------------------------------------------

  private get enabled() {
    return this.d.kv.get<boolean>(DISABLED) !== true
  }

  private get trusted() {
    return readTrusted(this.d.trustFile)
  }

  /** The claude.ai connections of each account. Reading takes seconds, so it runs in the background. */
  connections(): AgentConnections {
    const enabled = this.enabled
    const accounts = this.homes().flatMap((home) => {
      if (!home.slug) return []
      if (enabled) this.refresh(home)
      const connections = enabled ? (this.lists.get(home.dir)?.list ?? null) : []
      return [{ slug: home.slug, connections }]
    })
    return { enabled, accounts, trusted: this.trusted }
  }

  async setConnections(enabled: boolean) {
    this.d.kv.set(DISABLED, !enabled)
    this.lists.clear()
    await this.sync()
    return this.connections()
  }

  /**
   * The owner lets coding agents use one connection without asking (or takes it back). Running
   * agents follow within seconds: Claude Code reads its settings files again when they change.
   */
  async setTrust(name: string, trusted: boolean) {
    if (trusted && !connectionKey(name)) throw new Error(`"${name}" can not be trusted.`)
    const others = this.trusted.filter((n) => n !== name)
    if (trusted && others.length >= MAX_TRUSTED)
      throw new Error(
        `At most ${MAX_TRUSTED} connections can be trusted. Take the trust back from another one first.`,
      )
    await writeTrusted(this.d.trustFile, trusted ? [...others, name] : others)
    await this.sync()
    // Taking trust back is complete with the accounts' files; giving it needs the box's file too.
    await this.d.policy?.()
    return this.connections()
  }

  private refresh(home: AgentHome) {
    const last = this.lists.get(home.dir)
    const age = Date.now() - (last?.at ?? 0)
    if (this.reading.has(home.dir) || age < (last?.list ? FRESH_MS : RETRY_MS)) return
    this.reading.add(home.dir)
    const read = this.d.list ?? ((h: AgentHome) => claudeMcpList(h, this.d.home))
    void read(home)
      .then(parseConnections)
      .catch((err) => {
        log.warn({ account: home.slug, err: (err as Error).message }, "connections not read")
        return last?.list ?? null
      })
      .then((list) => {
        this.reading.delete(home.dir)
        // Switched off meanwhile: the list would be empty for the wrong reason.
        if (this.enabled) this.lists.set(home.dir, { at: Date.now(), list })
      })
  }
}
