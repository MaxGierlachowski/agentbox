import { existsSync } from "node:fs"
import { cp, mkdir, rm, writeFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import type {
  CatalogItem,
  LoginFlow,
  RunSummary,
  Selection,
  ToolkitIssue,
  ToolkitState,
} from "@workspace/contract"
import type { SecretStore } from "@workspace/infra/secrets"
import type { CatalogService } from "../catalog/service"
import { exec, execOk } from "../exec"
import type { FlowRegistry } from "../flows/flows"
import type { HermesFiles } from "../hermes/config"
import type { Hermes } from "../hermes/hermes"
import type { HermesRestart } from "../hermes/restart"
import { hostApply } from "../host/helper"
import type { Kv } from "../kv"
import { agentServer } from "../paseo/homes"
import type { JobContext, RunService } from "../runs/service"

const INSTALLED = "toolkit.installed"
/** Version whose own skills are on the box. */
const SKILLS_VERSION = "toolkit.skillsVersion"
const ISSUES = "toolkit.issues"
const DOCKER = "cli.docker"

/** Items agentbox manages itself during `agentbox up`; the toolkit never touches them. */
const CORE = new Set(["mcp.paseo", "cli.git"])

export interface ToolkitDeps {
  catalog: CatalogService
  hermes: Hermes
  files: HermesFiles
  runs: RunService
  kv: Kv
  secrets: SecretStore
  flows: FlowRegistry
  home: string
  /** Checked-out Hermes source of the pinned tag (optional-skills live there). */
  hermesSrc: string
  cacheDir: string
  /** Selected items from onboarding. */
  selection: () => Selection
  /** Called after changes so SOUL box facts stay current. */
  afterChange: () => Promise<void>
  /** Makes Hermes load new connectors without interrupting its work. */
  restart: Pick<HermesRestart, "needed" | "whenIdle">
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

export const mcpName = (id: string) => id.replace(/^mcp\./, "").replace(/[^a-z0-9_-]/g, "-")
const secretRef = (id: string, env: string) =>
  `catalog.${id.replace(/^[a-z]+\./, "")}.${env.toLowerCase()}`

const ORDER = { cli: 0, skill: 1, mcp: 2 } as const
const CLI_NAMES = { gh: "GitHub", glab: "GitLab" } as const

export class ToolkitService {
  private job: Job | null = null
  /** Connector id → its latest sign-in. */
  private readonly logins = new Map<string, string>()

  constructor(private readonly d: ToolkitDeps) {}

  private get host() {
    return this.d.host ?? hostApply
  }

  /** Installed items, including the core ones `agentbox up` sets up (paseo MCP, git). */
  installed() {
    return new Set([...CORE, ...(this.d.kv.get<string[]>(INSTALLED) ?? [])])
  }

  /** The installed connectors that also go to the coding agents, by name. */
  agentServers() {
    const servers: Record<string, Record<string, unknown>> = {}
    for (const id of this.installed()) {
      const item = this.d.catalog.item(id)
      const server = item && agentServer(item)
      if (server) servers[mcpName(id)] = server
    }
    return servers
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
    env: Record<string, Record<string, string>> = {},
  ): Promise<RunSummary> {
    const known = (id: string) => this.d.catalog.item(id) !== null
    const unknown = [...add, ...remove].filter((id) => !known(id))
    // An id that left the catalog (or never was in it) must not stop the rest.
    if (unknown.length && ![...add, ...remove].some(known))
      throw new Error(`Unknown catalog items: ${unknown.join(", ")}`)
    // Secrets the user entered: into the store first, so a retry doesn't need them again.
    for (const [id, vars] of Object.entries(env))
      for (const [name, value] of Object.entries(vars))
        if (value) await this.d.secrets.set(secretRef(id, name), value, "api_key")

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
          const changed = gone ? await this.removeItem(gone, ctx) : await this.installNext(job, ctx)
          if (changed) this.d.restart.needed()
        }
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
    const ids = job.queue.filter((id) => id.startsWith("cli."))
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
      // Docker adds a group, which only a restarted service gets.
      return item.kind === "mcp" || id === DOCKER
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
    else await this.installMcp(item, ctx)
  }

  private async removeItem(id: string, ctx: JobContext) {
    const item = this.d.catalog.item(id) as CatalogItem
    await ctx.step(`Remove ${item.name}`, async () => {
      if (item.kind === "skill") await this.removeSkill(item)
      else if (item.kind === "mcp") await this.d.files.removeMcpServer(mcpName(id))
      else ctx.log("Command line tools stay on the box; remove them with apt if you want.\n")
      this.markInstalled(id, false)
      this.setIssue(id, null)
    })
    return item.kind === "mcp"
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
    await this.host({ action: "cli", ids: [item.install.cli.plan] }, (l) => ctx.log(`${l}\n`))
  }

  // ---- skills --------------------------------------------------------------------------------

  private skillTargets(item: CatalogItem, name: string, category: string) {
    const dirs = [join(this.d.files.home, "skills", category, name)]
    if (item.targets.includes("claude") || item.targets.includes("paseo"))
      dirs.push(join(this.d.home, ".claude", "skills", name))
    return dirs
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
      // Bundled skills (skills/…) are seeded by Hermes itself; optional ones are copied in.
      if (s.path.startsWith("skills/")) {
        ctx.log(`${name} is part of the box\n`)
        return
      }
      const src = join(this.d.hermesSrc, s.path)
      if (!existsSync(src)) throw new Error(`${s.path} is missing on this box`)
      for (const dir of this.skillTargets(item, name, category)) {
        await rm(dir, { recursive: true, force: true })
        await cp(src, dir, { recursive: true })
      }
      ctx.log(`installed ${name}\n`)
      return
    }
    // git: shallow fetch of the pinned commit, then copy the folder.
    if (!s.repo || !s.sha) throw new Error(`${item.id}: git skill without repo/sha`)
    const checkout = join(this.d.cacheDir, "git", s.sha)
    if (!existsSync(join(checkout, s.path))) {
      await mkdir(checkout, { recursive: true })
      const git = (args: string[]) =>
        execOk(["git", "-C", checkout, ...args], {
          timeoutMs: 300_000,
          signal: ctx.signal,
          onLine: (l) => ctx.log(`${l}\n`),
        })
      if (!existsSync(join(checkout, ".git"))) {
        await git(["init", "-q"])
        await git(["remote", "add", "origin", s.repo])
      }
      await git(["fetch", "-q", "--depth", "1", "origin", s.sha])
      await git(["checkout", "-q", "FETCH_HEAD", "--", s.path])
    }
    for (const dir of this.skillTargets(item, name, category)) {
      await rm(dir, { recursive: true, force: true })
      await cp(join(checkout, s.path), dir, { recursive: true })
    }
    ctx.log(`installed ${name} @ ${s.sha.slice(0, 7)}\n`)
  }

  private async removeSkill(item: CatalogItem) {
    if (!("skill" in item.install)) return
    const s = item.install.skill
    if (s.source === "hermes-builtin" && s.path.startsWith("skills/")) return
    const name = basename(s.path)
    const category = s.category ?? (s.source === "agentbox" ? "agentbox" : "imported")
    for (const dir of this.skillTargets(item, name, category))
      await rm(dir, { recursive: true, force: true })
  }

  // ---- connectors (MCP servers) --------------------------------------------------------------

  /** Replaces `${NAME}` (item env) and `${gh.token}` with `${ENV}` references into Hermes' .env. */
  private async resolveTemplates(item: CatalogItem, values: string[]) {
    const env: Record<string, string> = {}
    for (const v of item.env) {
      const ref = secretRef(item.id, v.name)
      if (this.d.secrets.has(ref)) env[v.name] = this.d.secrets.reveal(ref)
      else if (v.required)
        throw new NeedsSetup(`${item.name} needs ${v.name}. Add it under Apps and services.`)
    }
    for (const cli of ["gh", "glab"] as const) {
      if (!values.some((x) => x.includes(`\${${cli}.token}`))) continue
      const r = await exec([cli, "auth", "token"], {
        env: { HOME: this.d.home },
        timeoutMs: 15_000,
      })
      const token = r.stdout.trim()
      if (r.code !== 0 || !token)
        throw new NeedsSetup(
          `${item.name} uses your ${CLI_NAMES[cli]} sign in. Sign in to ${CLI_NAMES[cli]} first.`,
        )
      this.d.runs.addRedaction(token)
      env[`AGENTBOX_${cli.toUpperCase()}_TOKEN`] = token
    }
    if (Object.keys(env).length) await this.d.files.setEnv(env)
    return (s: string) =>
      s.replace(
        /\$\{(gh|glab)\.token\}/g,
        (_m, cli: string) => `\${AGENTBOX_${cli.toUpperCase()}_TOKEN}`,
      )
  }

  private async installMcp(item: CatalogItem, ctx: JobContext) {
    if (!("mcp" in item.install)) return
    const m = item.install.mcp
    const strings =
      m.transport === "stdio"
        ? [m.command, ...m.args, ...Object.values(m.env ?? {})]
        : [m.url, ...Object.values(m.headers ?? {})]
    const fix = await this.resolveTemplates(item, strings)
    let server: Record<string, unknown>
    if (m.transport === "stdio") {
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(m.env ?? {})) env[k] = fix(v)
      for (const v of item.env) if (!(v.name in env)) env[v.name] = `\${${v.name}}`
      server = {
        command: m.command,
        args: m.args.map(fix),
        ...(Object.keys(env).length ? { env } : {}),
        enabled: true,
      }
    } else {
      const headers: Record<string, string> = {}
      for (const [k, v] of Object.entries(m.headers ?? {})) headers[k] = fix(v)
      server = {
        url: fix(m.url),
        ...(Object.keys(headers).length ? { headers } : {}),
        ...(item.auth.type === "oauth" ? { auth: "oauth" } : {}),
        // Pre-registered OAuth client, for services that do not register one on their own.
        ...(m.oauth?.client_id
          ? {
              oauth: {
                client_id: fix(m.oauth.client_id),
                client_secret: fix(m.oauth.client_secret ?? ""),
              },
            }
          : {}),
        enabled: true,
      }
    }
    await this.d.files.setMcpServer(mcpName(item.id), server)
    ctx.log(`added connector ${mcpName(item.id)}\n`)
  }

  /** Hermes writes this file at the end of a sign-in; `hermes mcp login` exits 0 even without it. */
  private signedInto(id: string) {
    return existsSync(join(this.d.files.home, "mcp-tokens", `${mcpName(id)}.json`))
  }

  /** OAuth sign-in for a connector; the consent page opens in the box's Chrome. */
  async connect(id: string): Promise<LoginFlow> {
    const item = this.d.catalog.item(id)
    if (item?.kind !== "mcp") throw new Error("This tool has no sign in")
    if (!this.installed().has(id)) throw new Error(`Install ${item.name} first`)
    const open = this.d.flows.pending(this.logins.get(id))
    if (open) return open
    const flow = this.d.flows.start(
      ["/usr/local/bin/hermes", "mcp", "login", mcpName(id)],
      {
        parse: (out) => ({ url: out.match(/(https:\/\/\S+)/)?.[1] }),
        autoAnswers: [{ match: /\[y\/N\]|\(y\/n\)/i, send: "y\r" }],
        verify: async () => {
          if (!this.signedInto(id)) throw new Error("The sign in did not finish. Try again.")
          return null
        },
      },
      {
        env: {
          HERMES_HOME: this.d.files.home,
          HOME: this.d.home,
          // Python's webbrowser honours BROWSER: the URL opens in the box's Chrome via CDP. Hermes
          // only tries to open a browser when a display is set (the box's desktop is :1).
          BROWSER: "/usr/local/lib/agentbox/open-url",
          DISPLAY: ":1",
        },
        onDone: () => {
          this.d.restart.needed()
          void this.d.restart.whenIdle()
        },
      },
    )
    this.logins.set(id, flow.flowId)
    return this.d.flows.settleUntil(
      flow.flowId,
      (f) => Boolean(f.url) || f.state !== "starting",
      10_000,
    )
  }
}

const tools = (n: number) => `${n} tool${n === 1 ? "" : "s"}`
