import { existsSync, lstatSync, readFileSync } from "node:fs"
import { cp, mkdir, readdir, rename, rm, writeFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import type {
  CatalogItem,
  Connection,
  LoginFlow,
  OwnServer,
  RunSummary,
  Selection,
  Target,
  ToolkitIssue,
  ToolkitState,
} from "@workspace/contract"
import type { SecretStore } from "@workspace/infra/secrets"
import type { CatalogService } from "../catalog/service"
import { type SkillRepos, shortHash } from "../catalog/skill-repos"
import { acceptCode, isCommunity, publisherOfItem, runsOf, trustOf } from "../catalog/trust"
import type { FlowRegistry } from "../flows/flows"
import { HermesFiles } from "../hermes/config"
import type { HermesRestart } from "../hermes/restart"
import { hostApply } from "../host/helper"
import type { Kv } from "../kv"
import { log } from "../log"
import {
  type Connectors,
  isAgentsOnly,
  type LocalServer,
  mcpName,
  secretRef,
} from "../mcp/connectors"
import type { McpLogins } from "../mcp/logins"
import type { AgentLogins } from "../paseo/agent-logins"
import type { ProgramFiles } from "../programs/files"
import type { JobContext, RunService } from "../runs/service"
import { skillStore } from "../skills/repo-links"

const INSTALLED = "toolkit.installed"
/** Version whose own skills are on the box. */
const SKILLS_VERSION = "toolkit.skillsVersion"
const ISSUES = "toolkit.issues"
const DOCKER = "cli.docker"
/** Item id → who the owner took it away from. Everybody else has it, also new assistants. */
const OFF = "toolkit.off"
/** Names of the connectors the box wrote into the assistants' configs. */
const WIRED = "toolkit.wired"
/** Where an assistant finds the token for the box's relay (in its .env). */
const RELAY_TOKEN = "AGENTBOX_MCP_TOKEN"
const FRESH_MS = 10 * 60_000

/** Items agentbox manages itself during `agentbox up`; the toolkit never touches them. */
const CORE = new Set(["mcp.paseo", "cli.git"])

export interface ToolkitDeps {
  catalog: CatalogService
  files: HermesFiles
  runs: RunService
  kv: Kv
  secrets: SecretStore
  flows: FlowRegistry
  home: string
  /** Checked-out Hermes source of the pinned tag (optional-skills live there). */
  hermesSrc: string
  repos: SkillRepos
  connectors: Connectors
  logins: McpLogins
  /** Sign ins that only Claude Code can do. */
  agentLogins: Pick<AgentLogins, "start" | "signOut">
  /** The assistants next to Ace. */
  assistants: () => { slug: string; name: string }[]
  /** Opens a page in the box's own browser. */
  openInBox: (url: string) => Promise<{ ok: boolean; message?: string | null }>
  /** Address of the box as its own browser sees it. */
  localOrigin: string
  /** Selected items from onboarding. */
  selection: () => Selection
  /** Called after changes so SOUL box facts stay current. */
  afterChange: () => Promise<void>
  /** Makes Hermes load new connectors without interrupting its work. */
  restart: Pick<HermesRestart, "needed" | "whenIdle">
  /** Command line programs that need no root. */
  programs: Pick<ProgramFiles, "install" | "remove">
  /** Root actions; replaced in tests. */
  host?: typeof hostApply
}

/** The install that is going on. Items picked meanwhile join its queue. */
interface Job {
  runId: string
  queue: string[]
  remove: string[]
  current: string | null
  results: Map<string, "installed" | "waiting" | "failed">
}

/** An item that can't be installed until the user signs in or enters a key; the run goes on. */
export class NeedsSetup extends Error {}

const ORDER = { cli: 0, skill: 1, mcp: 2 } as const

const isOwnSkill = (item: CatalogItem) =>
  "skill" in item.install && item.install.skill.source === "agentbox"
const forAgents = (item: CatalogItem) =>
  item.targets.includes("claude") || item.targets.includes("paseo")
/** Folder of a skill, which is also its name for whoever reads it. */
export const skillFolder = (item: CatalogItem) =>
  "skill" in item.install ? basename(item.install.skill.path) : ""

export class ToolkitService {
  private job: Job | null = null
  /** Connector id → its latest sign-in. */
  private readonly signIns = new Map<string, string>()
  private checking: Promise<void> | null = null

  constructor(private readonly d: ToolkitDeps) {}

  private get host() {
    return this.d.host ?? hostApply
  }

  /** Installed items, including the core ones `agentbox up` sets up (paseo MCP, git). */
  installed() {
    return new Set([...CORE, ...(this.d.kv.get<string[]>(INSTALLED) ?? [])])
  }

  private installedItems(kind: "mcp" | "skill") {
    return [...this.installed()]
      .filter((id) => id.startsWith(`${kind}.`) && !CORE.has(id))
      .flatMap((id) => this.d.catalog.item(id) ?? [])
  }

  // ---- who may use what ------------------------------------------------------------------------

  targets(): { id: Target; name: string }[] {
    const assistants = this.d.assistants()
    return [
      { id: "ace", name: "Ace" },
      ...assistants.map((a) => ({ id: `profile:${a.slug}` as const, name: a.name })),
      { id: "agents", name: "Coding agents" },
    ]
  }

  private off() {
    return this.d.kv.get<Record<string, Target[]>>(OFF) ?? {}
  }

  allows(id: string, target: Target) {
    if (target !== "agents" && this.isAgentsOnly(id)) return false
    return !this.off()[id]?.includes(target)
  }

  isAgentsOnly(id: string) {
    const item = this.d.catalog.item(id)
    return item !== null && isAgentsOnly(item)
  }

  /** Everybody who may use this item. */
  usedBy(id: string) {
    return this.targets().flatMap((t) => (this.allows(id, t.id) ? [t.id] : []))
  }

  private choose(id: string, targets: Target[]) {
    const off = this.targets().flatMap((t) => (targets.includes(t.id) ? [] : [t.id]))
    const { [id]: _old, ...rest } = this.off()
    this.d.kv.set(OFF, off.length ? { ...rest, [id]: off } : rest)
  }

  /** Gives items to one of them or takes them away; `share` makes it count. */
  chooseFor(target: Target, choice: Record<string, boolean>) {
    const all = this.targets().map((t) => t.id)
    for (const [id, on] of Object.entries(choice)) {
      const others = all.filter((t) => t !== target && this.allows(id, t))
      this.choose(id, on ? [...others, target] : others)
    }
  }

  async setTargets(choice: Record<string, Target[]>) {
    for (const [id, targets] of Object.entries(choice)) this.choose(id, targets)
    await this.share()
    return { ok: true }
  }

  /** Brings the configs of Ace, the other assistants and the coding agents up to date. */
  async share() {
    if (await this.syncAssistants()) this.d.restart.needed()
    await this.d.afterChange().catch(() => undefined)
    void this.d.restart.whenIdle()
  }

  /** Connectors and switched off skills of every assistant. Returns whether anything changed. */
  private async syncAssistants() {
    const { home } = this.d.files
    const homes: { target: Target; files: HermesFiles }[] = [
      { target: "ace", files: this.d.files },
      ...this.d.assistants().map(({ slug }) => ({
        target: `profile:${slug}` as const,
        files: new HermesFiles(join(home, "profiles", slug)),
      })),
    ]
    const items = this.installedItems("mcp")
    const wired = this.d.kv.get<string[]>(WIRED) ?? []
    const names = [...new Set([...wired, ...items.map((i) => mcpName(i.id))])]
    this.d.kv.set(WIRED, names)
    let changed = false
    for (const { target, files } of homes) {
      const servers = new Map<string, Record<string, unknown>>()
      for (const item of items) {
        const server = this.allows(item.id, target) && this.d.connectors.server(item, target)
        if (server) servers.set(mcpName(item.id), assistantServer(server))
      }
      if (servers.size && files.env(RELAY_TOKEN) !== this.d.connectors.relayToken(target))
        await files.setEnv({ [RELAY_TOKEN]: this.d.connectors.relayToken(target) })
      const now = files.mcpServers()
      for (const name of names) {
        const server = servers.get(name)
        if (JSON.stringify(now[name]) === JSON.stringify(server)) continue
        changed = true
        if (server) await files.setMcpServer(name, server)
        else await files.removeMcpServer(name)
      }
      changed = (await this.switchSkills(target, files)) || changed
    }
    // Everything the box wrote and no longer has is gone from all configs now.
    this.d.kv.set(
      WIRED,
      items.map((i) => mcpName(i.id)),
    )
    return changed
  }

  /** Skills the owner took away from an assistant are switched off, not deleted. */
  private async switchSkills(target: Target, files: HermesFiles) {
    const { skills } = files.readConfig() as { skills?: { disabled?: string[] } | null }
    const before = [skills?.disabled ?? []].flat()
    const managed = this.installedItems("skill").filter((item) => !isOwnSkill(item))
    const off = managed.filter((i) => !this.allows(i.id, target)).map(skillFolder)
    const on = managed.map(skillFolder).filter((name) => !off.includes(name))
    // Only what the box switched off itself comes back: the owner may have switched off others.
    const key = `toolkit.skillsOff.${target}`
    const ours = this.d.kv.get<string[]>(key) ?? []
    const after = [
      ...new Set([...before.filter((n) => !(ours.includes(n) && on.includes(n))), ...off]),
    ].sort()
    this.d.kv.set(key, off)
    if (JSON.stringify([...before].sort()) === JSON.stringify(after)) return false
    await files.updateConfig((doc) =>
      doc.set("skills", doc.createNode({ ...skills, disabled: after })),
    )
    return true
  }

  /** The installed connectors of the coding agents by name, the way Claude Code writes them. */
  agentServers() {
    return Object.fromEntries(
      this.installedItems("mcp").flatMap((item) => {
        const server = this.allows(item.id, "agents") && this.d.connectors.server(item, "agents")
        return server ? [[mcpName(item.id), claudeServer(server)]] : []
      }),
    )
  }

  /** Installed skills coding agents may have, without the ones about the box. */
  skills() {
    return this.installedItems("skill").filter((item) => !isOwnSkill(item))
  }

  /** Skills about the box itself: every coding agent has them. */
  boxSkills() {
    return this.installedItems("skill")
      .filter((item) => isOwnSkill(item) && forAgents(item))
      .map(skillFolder)
  }

  /** Skills every coding agent has where the owner chose nothing for the repository. */
  agentSkills() {
    return this.installedItems("skill")
      .filter((item) => !isOwnSkill(item) && forAgents(item) && this.allows(item.id, "agents"))
      .map(skillFolder)
  }

  private markInstalled(id: string, installed: boolean) {
    const set = this.installed()
    if (installed) set.add(id)
    else set.delete(id)
    this.d.kv.set(INSTALLED, [...set].sort())
  }

  private issues() {
    return this.d.kv.get<Record<string, ToolkitIssue>>(ISSUES) ?? {}
  }

  private setIssue(id: string, issue: ToolkitIssue | null) {
    const { [id]: _old, ...rest } = this.issues()
    this.d.kv.set(ISSUES, issue ? { ...rest, [id]: issue } : rest)
  }

  get(): ToolkitState {
    const ids = [...this.installed()]
    const mcps = ids.filter((i) => i.startsWith("mcp."))
    const job = this.job
    return {
      selection: this.catalogued(this.d.selection()),
      installed: {
        skills: ids.filter((i) => i.startsWith("skill.")),
        mcps,
        clis: ids.filter((i) => i.startsWith("cli.")),
      },
      connected: mcps.filter((id) => this.signedInto(id)),
      issues: Object.values(this.issues()),
      run: job && {
        id: job.runId,
        done: job.results.size,
        total: job.results.size + job.queue.length + (job.current ? 1 : 0),
        current: job.current && (this.d.catalog.item(job.current)?.name ?? null),
      },
    }
  }

  /** Without items that left the catalog since they were picked. */
  private catalogued(s: Selection): Selection {
    const known = (ids: string[]) => ids.filter((id) => this.d.catalog.item(id))
    return { skills: known(s.skills), mcps: known(s.mcps), clis: known(s.clis) }
  }

  async apply(
    add: string[],
    remove: string[],
    actor: string,
    {
      env = {},
      accept = {},
      targets = {},
    }: {
      env?: Record<string, Record<string, string>>
      accept?: Record<string, string>
      targets?: Record<string, Target[]>
    } = {},
  ): Promise<RunSummary> {
    const known = (id: string) => this.d.catalog.item(id) !== null
    const unknown = [...add, ...remove].filter((id) => !known(id))
    // An id that left the catalog (or never was in it) must not stop the rest.
    if (unknown.length && ![...add, ...remove].some(known))
      throw new Error(`Unknown catalog items: ${unknown.join(", ")}`)
    this.confirm(add.filter(known), actor, accept)
    for (const [id, chosen] of Object.entries(targets)) if (known(id)) this.choose(id, chosen)
    // Secrets the user entered: into the store first, so a retry doesn't need them again.
    for (const [id, vars] of Object.entries(env))
      for (const [name, value] of Object.entries(vars))
        if (value) await this.d.secrets.set(secretRef(id, name), value.trim(), "api_key")

    const installed = this.installed()
    const ids = this.d.catalog
      .withRequirements(add.filter(known))
      .filter((id) => !CORE.has(id) && (add.includes(id) || !installed.has(id)))
    // Its group is as good as root, so the assistant (the CLI identity) cannot give it to itself.
    const hasDocker =
      installed.has(DOCKER) || this.job?.current === DOCKER || this.job?.queue.includes(DOCKER)
    if (actor === "cli" && ids.includes(DOCKER) && !hasDocker)
      throw new Error("Docker gives full control of the box. The owner can add it in Settings.")
    const removing = remove.filter((id) => known(id) && !CORE.has(id))
    if (this.job && !this.d.runs.isStopping(this.job.runId)) {
      this.join(this.job, ids, removing, env)
      return this.d.runs.get(this.job.runId)
    }
    if (this.job) throw new Error("The last install is still stopping. Try again in a minute.")

    for (const id of ids) this.setIssue(id, null)
    const job: Job = {
      runId: "",
      queue: this.sorted(ids),
      remove: removing,
      current: null,
      results: new Map(),
    }
    const title =
      removing.length && !ids.length
        ? `Remove ${tools(removing.length)}`
        : `Install ${tools(ids.length)}`
    const run = this.d.runs.start(title, actor, async (ctx) => {
      if (unknown.length) ctx.log(`Not in the catalog: ${unknown.join(", ")}\n`)
      // Yields once, so the job is stored before its first item starts.
      await Promise.resolve()
      await this.work(job, ctx)
      this.report(job, ctx)
    })
    job.runId = run.id
    this.job = job
    return run
  }

  /**
   * Things from public directories run foreign code or give the assistant foreign instructions. They
   * need the owner's yes to exactly this version, and Ace (the CLI identity) cannot say it.
   */
  private confirm(ids: string[], actor: string, accept: Record<string, string>) {
    const installed = this.installed()
    const fresh = ids.flatMap((id) => {
      const item = this.d.catalog.offered(id)
      // Entering a key for something that is there already changes nothing about what runs.
      const isNew = !this.d.catalog.kept(id) && !installed.has(id)
      return item && isCommunity(item) && (isNew || accept[id]) ? [item] : []
    })
    for (const item of fresh) {
      if (actor === "cli")
        throw new Error(
          `${item.name} is not checked by Agentbox. Only the owner can add it, in the app under Apps and services.`,
        )
      if (accept[item.id] !== acceptCode(item))
        throw new Error(`${item.name} is new or has changed. Look at it and confirm it first.`)
      const folder = skillFolder(item)
      const taken = this.installedItems("skill").some(
        (other) => other.id !== item.id && skillFolder(other) === folder,
      )
      const isTheirs = !installed.has(item.id) && folder && this.hasOwnSkill(folder)
      if (folder && (taken || isTheirs))
        throw new Error(`There is already a skill called ${folder}. Remove that one first.`)
    }
    for (const item of fresh) this.d.catalog.keep(item)
  }

  /** A skill of that name which the box did not install. */
  private hasOwnSkill(folder: string) {
    return [this.d.files.home, join(this.d.home, ".claude")].some((dir) =>
      ["", "imported"].some((category) => existsSync(join(dir, "skills", category, folder))),
    )
  }

  /** A connector the owner enters by hand. */
  async addServer(input: OwnServer & { targets?: Target[] }, actor: string) {
    if (actor === "cli") throw new Error("Only the owner can add an own connection, in the app.")
    const slug = input.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 30)
    const id = `mcp.own-${slug || shortHash(input.name)}`
    if (this.installed().has(id) || id in this.issues())
      throw new Error(`There is already a connection called ${input.name}.`)
    const { server } = input
    // A value is a header of the address, unless the address names it itself: `?key=${KEY}`. Header
    // names are no variable names, so each gets one.
    const isHeader = (key: string) =>
      server.transport === "http" && !server.url.includes(`{${key}}`)
    const names = Object.keys(input.secrets).map((key) => ({
      key,
      name: isHeader(key) ? key.toUpperCase().replace(/[^A-Z0-9]+/g, "_") : key,
    }))
    const headers = names.filter(({ key }) => isHeader(key))
    const item: CatalogItem = {
      ...{ id, kind: "mcp", name: input.name, summary: input.name, source: ["own"] },
      ...{ tier: "T3", licence: "unknown", roles: [], targets: ["hermes", "paseo"] },
      ...{ pinned_version: null, requires: [], tags: [] },
      auth: { type: names.length ? "api_key" : "none" },
      env: names.map(({ name }) => ({ name, secret: true, required: true })),
      install: {
        mcp:
          server.transport === "http" && headers.length
            ? {
                ...server,
                headers: Object.fromEntries(headers.map(({ key, name }) => [key, `\${${name}}`])),
              }
            : server,
      },
    }
    this.d.catalog.keep(item)
    const env = Object.fromEntries(names.map(({ key, name }) => [name, input.secrets[key] ?? ""]))
    const run = await this.apply([id], [], actor, {
      env: { [id]: env },
      targets: input.targets && { [id]: input.targets },
    })
    return { id, run }
  }

  /** After a CLI sign-in: (re)installs the connectors that reuse that login. */
  async signedIn(cli: "gh" | "glab") {
    const known = [...this.installed(), ...Object.keys(this.issues())]
    const ids = known.filter((id) => this.d.catalog.item(id)?.auth.from === `cli.${cli}`)
    if (ids.length) await this.apply([...new Set(ids)], [], "agentbox")
  }

  private sorted(ids: string[]) {
    const order = (id: string) => ORDER[(this.d.catalog.item(id) as CatalogItem).kind]
    return [...ids].sort((a, b) => order(a) - order(b))
  }

  /** Adds items to the running install: ahead of the rest, because somebody just asked for them. */
  private join(
    job: Job,
    add: string[],
    remove: string[],
    env: Record<string, Record<string, string>>,
  ) {
    const installed = this.installed()
    const extra = add.filter(
      (id) => env[id] || !(job.queue.includes(id) || job.current === id || installed.has(id)),
    )
    for (const id of extra) {
      job.results.delete(id)
      this.setIssue(id, null)
    }
    const keep = job.queue.filter((id) => !extra.includes(id) && !remove.includes(id))
    job.queue = [...this.sorted(extra), ...keep]
    job.remove = [...new Set([...job.remove.filter((id) => !add.includes(id)), ...remove])]
  }

  private async work(job: Job, ctx: JobContext) {
    const more = () => !ctx.signal.aborted && job.queue.length + job.remove.length > 0
    try {
      await this.prepareClis(job, ctx)
      do {
        while (more()) {
          const gone = job.remove.shift()
          const restart = gone ? await this.removeItem(gone, ctx) : await this.installNext(job, ctx)
          if (restart) this.d.restart.needed()
        }
        if (await this.syncAssistants()) this.d.restart.needed()
        await this.d.afterChange().catch(() => undefined)
      } while (more())
    } finally {
      // Right after the last look at the queue, so nothing can join a run that is over.
      this.job = null
      // The run does not wait for it: Ace may be busy with the owner's work for a while.
      void this.d.restart.whenIdle()
    }
  }

  /** Installs all command line tools at once; what fails here is tried again on its own. */
  private async prepareClis(job: Job, ctx: JobContext) {
    const isHostPlan = (item: CatalogItem | null) =>
      item && "cli" in item.install && "plan" in item.install.cli
    const ids = job.queue.filter((id) => isHostPlan(this.d.catalog.item(id)))
    if (ids.length < 2) return
    await ctx
      .step("Command line tools", () => this.host({ action: "cli", ids }, (l) => ctx.log(`${l}\n`)))
      .catch(() => undefined)
  }

  /** Installs one item. Never throws: one broken item must not stop the others. */
  private async installNext(job: Job, ctx: JobContext) {
    const id = job.queue.shift() as string
    const item = this.d.catalog.item(id) as CatalogItem
    job.current = id
    try {
      await ctx.step(item.name, () => this.installItem(item, ctx))
      this.markInstalled(id, true)
      this.setIssue(id, null)
      job.results.set(id, "installed")
      if (item.kind === "mcp") void this.d.connectors.check(item).catch(() => undefined)
      // Docker adds a group, which only a restarted service gets.
      return id === DOCKER
    } catch (err) {
      if (ctx.signal.aborted) {
        job.queue.unshift(id)
        return false
      }
      const state = err instanceof NeedsSetup ? "waiting" : "failed"
      const message =
        err instanceof NeedsSetup ? err.message : `${item.name} could not be installed.`
      this.setIssue(id, { id, name: item.name, state, message })
      job.results.set(id, state)
      return false
    } finally {
      job.current = null
    }
  }

  private async installItem(item: CatalogItem, ctx: JobContext) {
    const installed = this.installed()
    const missing = item.requires.find((id) => !installed.has(id))
    if (missing)
      throw new Error(`${item.name} needs ${this.d.catalog.item(missing)?.name ?? missing} first.`)
    if (item.kind === "cli") await this.installCli(item, ctx)
    else if (item.kind === "skill") await this.installSkill(item, ctx)
    else this.installMcp(item, ctx)
  }

  private async removeItem(id: string, ctx: JobContext) {
    const item = this.d.catalog.item(id) as CatalogItem
    await ctx.step(`Remove ${item.name}`, async () => {
      if (item.kind === "skill") await this.removeSkill(item)
      else if (item.kind === "mcp") await this.forgetConnector(item)
      else if ("cli" in item.install && !("plan" in item.install.cli))
        await this.d.programs.remove(item.id, item.install.cli)
      else ctx.log("Command line tools stay on the box; remove them with apt if you want.\n")
      this.markInstalled(id, false)
      this.setIssue(id, null)
      this.d.catalog.drop(id)
      const { [id]: _old, ...off } = this.off()
      this.d.kv.set(OFF, off)
    })
    return false
  }

  /** The last word of a run: fails it when something is missing, so nobody takes it for complete. */
  private report(job: Job, ctx: JobContext) {
    const names = (state: "waiting" | "failed") =>
      [...job.results]
        .filter(([, result]) => result === state)
        .map(([id]) => this.d.catalog.item(id)?.name ?? id)
    const failed = names("failed")
    const waiting = names("waiting")
    const total = job.results.size + job.queue.length
    const done = `${total - job.queue.length - failed.length - waiting.length} of ${total} installed.`
    if (waiting.length) ctx.log(`Waiting for a sign in or key: ${waiting.join(", ")}.\n`)
    if (ctx.signal.aborted) throw new Error(`Stopped. ${done}`)
    if (failed.length) throw new Error(`${done} Not installed: ${failed.join(", ")}.`)
    if (total) ctx.log(`${done}\n`)
  }

  // ---- CLIs ----------------------------------------------------------------------------------

  private async installCli(item: CatalogItem, ctx: JobContext) {
    if (!("cli" in item.install)) return
    const onLine = (line: string) => ctx.log(`${line}\n`)
    const { cli } = item.install
    if ("plan" in cli) await this.host({ action: "cli", ids: [cli.plan] }, onLine)
    else await this.d.programs.install(item.id, cli, onLine, ctx.signal)
  }

  // ---- skills --------------------------------------------------------------------------------

  private skillTargets(item: CatalogItem, name: string, category: string) {
    const dirs = [join(this.d.files.home, "skills", category, name)]
    if (!isOwnSkill(item) || forAgents(item)) dirs.push(join(skillStore(this.d.home), name))
    return dirs
  }

  /** What the owner reads before a skill of our catalog is installed. */
  async readSkill(item: CatalogItem) {
    if (!("skill" in item.install)) return null
    const { source, path } = item.install.skill
    const own = this.d.catalog.data.skills[path]
    if (own) return { text: own["SKILL.md"] ?? "", files: Object.keys(own).sort() }
    const dir = join(this.d.hermesSrc, path)
    if (source !== "hermes-builtin" || !existsSync(join(dir, "SKILL.md"))) return null
    const files = await readdir(dir, { recursive: true, withFileTypes: true })
    return {
      text: readFileSync(join(dir, "SKILL.md"), "utf8"),
      files: files
        .filter((f) => f.isFile())
        .map((f) => join(f.parentPath, f.name).slice(dir.length + 1))
        .sort(),
    }
  }

  /** The files of a skill that comes with agentbox. */
  private async writeOwnSkill(item: CatalogItem) {
    if (!("skill" in item.install)) return
    const { path, category = "agentbox" } = item.install.skill
    const files = this.d.catalog.data.skills[path]
    if (!files) throw new Error(`Skill files for ${item.id} are missing from this build`)
    for (const dir of this.skillTargets(item, basename(path), category)) {
      for (const [rel, content] of Object.entries(files)) {
        await mkdir(dirname(join(dir, rel)), { recursive: true })
        await writeFile(join(dir, rel), content, { mode: 0o644 })
      }
    }
  }

  /**
   * After an update: the skills about the box itself describe the version that runs now, and new ones
   * arrive on a box that was set up before they existed. Once per version, so that what Ace or the
   * owner changes in between stays until the next update.
   */
  async refreshOwnSkills(version: string) {
    if (this.d.kv.get<string>(SKILLS_VERSION) === version) return false
    const own = (this.d.catalog.bundle("base")?.skills ?? [])
      .map((id) => this.d.catalog.item(id) as CatalogItem)
      .filter((item) => "skill" in item.install && item.install.skill.source === "agentbox")
    const installed = this.installed()
    // Not set up yet: the first install brings them.
    if (!own.some((item) => installed.has(item.id))) return false
    for (const item of own) {
      await this.writeOwnSkill(item)
      this.markInstalled(item.id, true)
    }
    this.d.kv.set(SKILLS_VERSION, version)
    return true
  }

  private async installSkill(item: CatalogItem, ctx: JobContext) {
    if (!("skill" in item.install)) return
    const s = item.install.skill
    const name = basename(s.path)
    const category = s.category ?? (s.source === "agentbox" ? "agentbox" : "imported")
    if (s.source === "agentbox") {
      await this.writeOwnSkill(item)
      ctx.log(`installed ${name}\n`)
      return
    }
    if (s.source === "hermes-builtin") {
      const src = join(this.d.hermesSrc, s.path)
      if (!existsSync(src)) throw new Error(`${s.path} is missing on this box`)
      // Bundled skills (skills/…) reach Ace by themselves; optional ones are copied in.
      const [ace, ...agents] = this.skillTargets(item, name, category) as [string, ...string[]]
      for (const dir of s.path.startsWith("skills/") ? agents : [ace, ...agents]) {
        await rm(dir, { recursive: true, force: true })
        await cp(src, dir, { recursive: true })
      }
      ctx.log(`installed ${name}\n`)
      return
    }
    if (!s.repo || !s.sha) throw new Error(`${item.id}: git skill without repo/sha`)
    const folder = await this.d.repos.folder(s.repo, s.sha, s.path, ctx.signal)
    for (const dir of this.skillTargets(item, name, category)) {
      await rm(dir, { recursive: true, force: true })
      await cp(folder, dir, { recursive: true })
    }
    ctx.log(`installed ${name} @ ${s.sha.slice(0, 7)}\n`)
  }

  private async removeSkill(item: CatalogItem) {
    if (!("skill" in item.install)) return
    const s = item.install.skill
    const name = basename(s.path)
    const category = s.category ?? (s.source === "agentbox" ? "agentbox" : "imported")
    const [ace, ...agents] = this.skillTargets(item, name, category) as [string, ...string[]]
    const isBundled = s.source === "hermes-builtin" && s.path.startsWith("skills/")
    for (const dir of isBundled ? agents : [ace, ...agents])
      await rm(dir, { recursive: true, force: true })
  }

  // ---- connectors (MCP servers) --------------------------------------------------------------

  /** The configs follow at the end of the run (`syncAssistants`). */
  private installMcp(item: CatalogItem, ctx: JobContext) {
    const key = this.d.connectors.missingKey(item)
    if (key) throw new NeedsSetup(`${item.name} needs ${key.name}. Add it under Apps and services.`)
    ctx.log(`added connector ${mcpName(item.id)}\n`)
  }

  private async forgetConnector(item: CatalogItem) {
    await this.forgetSignIn(item)
    for (const v of item.env) await this.d.secrets.delete(secretRef(item.id, v.name))
    this.d.connectors.setStatus(item.id, null)
  }

  private async forgetSignIn(item: CatalogItem) {
    const name = mcpName(item.id)
    if (isAgentsOnly(item)) await this.d.agentLogins.signOut(name)
    else await this.d.logins.forget(name, this.connectorNames())
  }

  private connectorNames() {
    return this.installedItems("mcp").map((i) => mcpName(i.id))
  }

  /** Signs in through Agentbox's own app at Google. */
  viaCloud(item: CatalogItem) {
    return this.d.connectors.loginTarget(item)?.google !== undefined
  }

  signedInto(id: string) {
    if (this.isAgentsOnly(id)) return this.d.connectors.status(id)?.state === "connected"
    return this.d.logins.has(mcpName(id))
  }

  /** The connector behind a name of the relay, if the caller may use it. */
  connectorFor(name: string, target: Target) {
    const item = this.installedItems("mcp").find((i) => mcpName(i.id) === name)
    return item && !isAgentsOnly(item) && this.allows(item.id, target) ? item : null
  }

  private connector(id: string) {
    const item = this.d.catalog.item(id)
    if (item?.kind !== "mcp" || CORE.has(id)) throw new Error("This is no connection")
    return item
  }

  /**
   * Sign in at the service of a connector. It comes back to `origin`, the address the owner has the
   * box open at, or happens in the box's own browser.
   */
  async connect(id: string, origin?: string): Promise<LoginFlow> {
    const item = this.connector(id)
    if (item.blocked) throw new Error(item.blocked)
    if (!this.installed().has(id)) throw new Error(`Install ${item.name} first`)
    const open = this.d.flows.pending(this.signIns.get(id))
    if (isAgentsOnly(item)) {
      if (open) return open
      const flow = await this.d.agentLogins.start(mcpName(id))
      if (flow.url) await this.d.openInBox(flow.url)
      this.signIns.set(id, flow.flowId)
      return flow
    }
    const target = this.d.connectors.loginTarget(item)
    if (!target) throw new Error("This tool has no sign in")
    // Services send people back to a safe address or to the machine itself only.
    const own = origin ? new URL(origin) : null
    const isSafe = own?.protocol === "https:" || own?.hostname === "localhost"
    // Google sends the owner back to the control plane, so any browser of theirs will do.
    if (target.google) return this.d.logins.start(target, "")
    // A client the owner registered knows the address of the box's own browser.
    const inBox = !own || !isSafe || target.client !== undefined
    if (inBox && open) return open
    const flow = await this.d.logins.start(target, inBox ? this.d.localOrigin : own.origin)
    if (inBox && flow.url) await this.d.openInBox(flow.url)
    this.signIns.set(id, flow.flowId)
    return flow
  }

  /** A sign in is done: ask the service right away, only its answer counts. */
  async signedInAt(name: string) {
    const item = this.installedItems("mcp").find((i) => mcpName(i.id) === name)
    if (item) await this.d.connectors.check(item)
  }

  async signOut(id: string) {
    const item = this.connector(id)
    await this.forgetSignIn(item)
    this.d.connectors.setStatus(item.id, { state: "login", message: null, tools: [] })
    return { ok: true }
  }

  async check(id: string): Promise<Connection> {
    const item = this.connector(id)
    await this.d.connectors.check(item)
    return this.connection(item)
  }

  private connection(item: CatalogItem): Connection {
    const { id, name, summary } = item
    const status = this.d.connectors.status(id)
    const issue = this.issues()[id]
    const state = this.d.connectors.missingKey(item)
      ? "key"
      : issue?.state === "failed"
        ? "error"
        : (status?.state ?? "checking")
    return {
      ...{ id, name, summary, state },
      trust: trustOf(item),
      message: issue?.message ?? status?.message ?? null,
      checkedAt: status?.at ?? null,
      signIn: item.auth.type === "oauth" || state === "login" || this.signedInto(id),
      targets: this.usedBy(id),
      tools: status?.tools ?? [],
      runs: runsOf(item) ?? "",
      version: item.pinned_version,
      publisher: publisherOfItem(item),
    }
  }

  /** Every connector the owner picked, also one that waits for a key. */
  connections(): Connection[] {
    const waiting = Object.keys(this.issues())
      .filter((id) => id.startsWith("mcp.") && !this.installed().has(id))
      .flatMap((id) => this.d.catalog.item(id) ?? [])
    void this.refreshStates()
    return [...this.installedItems("mcp"), ...waiting].map((item) => this.connection(item))
  }

  /** Names of those of these connectors that are not there or not signed in. */
  missing = (ids: string[]) =>
    ids.flatMap((id) => {
      const item = this.d.catalog.item(id)
      const state = this.installed().has(id) && item ? this.connection(item).state : "login"
      return item && (state === "login" || state === "key") ? [item.name] : []
    })

  /** Asks the services whose last answer is old, one after the other: each may start a program. */
  private refreshStates() {
    this.checking ??= (async () => {
      for (const item of this.installedItems("mcp")) {
        const at = this.d.connectors.status(item.id)?.at
        if (!at || Date.now() - Date.parse(at) > FRESH_MS) await this.d.connectors.check(item)
      }
    })()
      .catch((err) => log.warn({ err: (err as Error).message }, "connections not checked"))
      .finally(() => {
        this.checking = null
      })
    return this.checking
  }

  /** Boxes from before the skills of the coding agents had a folder of their own. */
  async adoptOldSkills() {
    for (const item of this.installedItems("skill").filter(forAgents)) {
      const old = join(this.d.home, ".claude", "skills", skillFolder(item))
      const dir = join(skillStore(this.d.home), skillFolder(item))
      if (existsSync(dir) || !lstatSync(old, { throwIfNoEntry: false })?.isDirectory()) continue
      await mkdir(dirname(dir), { recursive: true })
      await rename(old, dir)
    }
  }

  /** Boxes from before the box held the sign ins itself: takes over what Hermes has. */
  async adoptOldSignIns() {
    const dir = join(this.d.files.home, "mcp-tokens")
    const read = (file: string) => {
      const path = join(dir, file)
      return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null
    }
    for (const { id } of this.installedItems("mcp")) {
      const name = mcpName(id)
      try {
        const tokens = read(`${name}.json`)
        const client = read(`${name}.client.json`)
        if (tokens?.access_token && client?.client_id)
          await this.d.logins.adopt(name, client, tokens)
      } catch (err) {
        log.warn({ name, err: (err as Error).message }, "old sign in not taken over")
      }
    }
  }
}

const tools = (n: number) => `${n} tool${n === 1 ? "" : "s"}`

/** A connector the way Hermes writes it. The token lies in its .env. */
const assistantServer = (s: LocalServer): Record<string, unknown> =>
  "url" in s
    ? { url: s.url, headers: { Authorization: `Bearer \${${RELAY_TOKEN}}` }, enabled: true }
    : {
        command: s.command,
        args: s.args,
        ...(Object.keys(s.env).length && { env: s.env }),
        enabled: true,
      }

const claudeServer = (s: LocalServer): Record<string, unknown> =>
  "url" in s
    ? {
        ...{ type: "http", url: s.url },
        ...(s.token && { headers: { Authorization: `Bearer ${s.token}` } }),
      }
    : { type: "stdio", ...s }
