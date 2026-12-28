import type { CatalogItem, CliSignIn, FoundProgram, LoginFlow, Program } from "@workspace/contract"
import type { CatalogService } from "../catalog/service"
import { shortHash } from "../catalog/skill-repos"
import { acceptCode, trustOf } from "../catalog/trust"
import { exec } from "../exec"
import type { FlowRegistry } from "../flows/flows"
import type { CliService } from "../git/clis"
import type { Kv } from "../kv"
import { log } from "../log"
import type { NpmCli, ProgramFiles } from "./files"

const REGISTRY = "https://registry.npmjs.org"
const FRESH_MS = 10 * 60_000
/** Item id → what the program said last. */
const STATES = "programs.states"
/** Item id → how the owner's own program is started to sign in. */
const COMMANDS = "programs.commands"
const OFFLINE = /ENOTFOUND|ECONN|EAI_AGAIN|ETIMEDOUT|fetch failed|timed? ?out|no such host/i
/** These sign in through `CliService`, which also takes care of git and the SSH key. */
const GIT_CLIS = { "cli.gh": "gh", "cli.glab": "glab" } as const

interface PackageInfo {
  version: string
  description?: string
  bin?: string | Record<string, string>
  repository?: string | { url?: string }
}

interface State {
  signedIn: boolean
  account: string | null
  at: number
}

/** The package in "npm install -g @scope/name", an npm address or a plain name. */
export function packageIn(text: string) {
  const words = text
    .replace(/https:\/\/(www\.)?npmjs\.com\/package\//, "")
    .split(/\s+/)
    .filter((w) => w && !w.startsWith("-"))
  const isTool = /^(sudo|npm|npx|pnpm|yarn|bun|bunx|install|i|add|global|dlx|exec)$/
  const name = words.find((w) => !isTool.test(w))?.replace(/(?<=.)@[^/]*$/, "")
  return name && /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i.test(name) ? name : null
}

/** "infisical login --plain" → its arguments. Never a shell. */
export function signInArgs(command: string, bin: string) {
  const [first, ...rest] = command.trim().split(/\s+/).filter(Boolean)
  const args = first === bin ? rest : first ? [first, ...rest] : []
  if (!args.length) throw new Error("Enter how the program signs in, for example login.")
  if (/(token|password|secret|api-?key)[=\s]\S/i.test(args.join(" ")))
    throw new Error("Leave out the key. You are asked for it in the next step.")
  return args
}

/** The command line programs on the box, and signing the owner in without a terminal. */
export class ProgramService {
  /** Item id → its latest sign in. */
  private readonly flows = new Map<string, string>()
  private readonly asking = new Map<string, Promise<State>>()

  constructor(
    private readonly d: {
      catalog: CatalogService
      installed: () => Set<string>
      files: ProgramFiles
      flows: FlowRegistry
      clis: CliService
      kv: Kv
      home: string
      openInBox: (url: string) => Promise<unknown>
      /** The assistants are told what is signed in. */
      afterChange: () => Promise<void>
    },
  ) {}

  private states() {
    return this.d.kv.get<Record<string, State>>(STATES) ?? {}
  }

  private setState(id: string, state: State | null) {
    const { [id]: _old, ...rest } = this.states()
    this.d.kv.set(STATES, state ? { ...rest, [id]: state } : rest)
  }

  private items() {
    return [...this.d.installed()]
      .filter((id) => id.startsWith("cli."))
      .flatMap((id) => this.d.catalog.item(id) ?? [])
  }

  private npm(item: CatalogItem): NpmCli | null {
    return "cli" in item.install && "npm" in item.install.cli ? item.install.cli : null
  }

  private recipe(item: CatalogItem): CliSignIn | null {
    const own = this.d.kv.get<Record<string, string[]>>(COMMANDS)?.[item.id]
    return item.sign_in ? { ...item.sign_in, ...(own && { start: own }) } : null
  }

  private program(id: string) {
    const item = this.items().find((i) => i.id === id)
    const cli = item && this.npm(item)
    const recipe = item && this.recipe(item)
    if (!item || !cli || !recipe)
      throw new Error("This program is not installed or has no sign in.")
    return { item, cli, recipe, bin: this.d.files.link(cli.bin) }
  }

  async list(): Promise<Program[]> {
    const git = await this.d.clis.status().catch(() => [])
    return this.items().map((item) => {
      const cli = this.npm(item)
      const version = cli ? this.d.files.version(item.id, cli) : item.pinned_version
      const offered = cli ? item.pinned_version : null
      const common = {
        ...{ id: item.id, name: item.name, summary: item.summary, version },
        trust: trustOf(item) as Program["trust"],
        newVersion: version && offered !== version ? offered : null,
        flow: this.d.flows.pending(this.flows.get(item.id)),
      }
      const known = git.find((c) => `cli.${c.id}` === item.id)
      if (known)
        return {
          ...common,
          version: known.version,
          signIn: {
            ...{ state: known.authed ? ("in" as const) : ("out" as const), account: known.user },
            ...{ startsHere: true, canSignOut: false, command: null },
          },
          flow: known.flow ?? null,
        }
      const recipe = this.recipe(item)
      if (!cli || !recipe) return { ...common, signIn: null }
      const state = this.states()[item.id]
      if (!state || Date.now() - state.at > FRESH_MS) this.askSoon(item.id)
      return {
        ...common,
        signIn: {
          state: state ? (state.signedIn ? "in" : "out") : "checking",
          account: state?.account ?? null,
          startsHere: recipe.asks ?? false,
          canSignOut: recipe.signOut !== undefined,
          command: trustOf(item) === "verified" ? null : `${cli.bin} ${recipe.start.join(" ")}`,
        },
      }
    })
  }

  isSignedIn = (id: string) => this.states()[id]?.signedIn === true

  /** Names of the signed in ones, for the assistants. */
  signedIn() {
    const states = this.states()
    return this.items().flatMap((item) => {
      const { signedIn, account } = states[item.id] ?? {}
      const bin = this.npm(item)?.bin
      return bin && signedIn ? [account ? `${bin} (${account})` : bin] : []
    })
  }

  private askSoon(id: string) {
    this.ask(id).catch((err) => log.warn({ id, err: (err as Error).message }, "program not asked"))
  }

  /** Asks the program itself, once at a time. Its answer can hold a token, so it goes nowhere. */
  private ask(id: string) {
    const running = this.asking.get(id)
    if (running) return running
    const asked = this.askNow(id).finally(() => this.asking.delete(id))
    this.asking.set(id, asked)
    return asked
  }

  private async askNow(id: string): Promise<State> {
    const { recipe, bin } = this.program(id)
    const before = this.states()[id]
    let state: State = { signedIn: false, account: null, ...before, at: Date.now() }
    if (recipe.check) {
      const r = await exec([bin, ...recipe.check], {
        ...{ cwd: this.d.home, env: { HOME: this.d.home, CI: "1", NO_COLOR: "1" } },
        timeoutMs: 30_000,
      })
      const out = `${r.stdout}\n${r.stderr}`
      const signedIn = r.code === 0 && (!recipe.expect || out.includes(recipe.expect))
      const account = out.match(/[\w.+-]+@[\w-]+\.[\w.-]+\w/)?.[0] ?? null
      // Without a network nobody knows; what was true before still counts.
      if (signedIn || !before || !OFFLINE.test(out))
        state = { signedIn, account: signedIn ? account : null, at: Date.now() }
    }
    this.setState(id, state)
    if (before?.signedIn !== state.signedIn) await this.d.afterChange().catch(() => undefined)
    return state
  }

  async signIn(id: string, command?: string): Promise<LoginFlow> {
    if (id in GIT_CLIS) return this.d.clis.authStart(GIT_CLIS[id as keyof typeof GIT_CLIS])
    const { item, cli, bin } = this.program(id)
    const open = this.d.flows.pending(this.flows.get(id))
    if (open) return open
    if (command && trustOf(item) !== "verified") {
      const all = this.d.kv.get<Record<string, string[]>>(COMMANDS) ?? {}
      this.d.kv.set(COMMANDS, { ...all, [id]: signInArgs(command, cli.bin) })
    }
    const { recipe } = this.program(id)
    const verify = async () => {
      // An answer from before the sign in does not count.
      await this.asking.get(id)?.catch(() => undefined)
      if (!recipe.check) this.setState(id, { signedIn: true, account: null, at: Date.now() })
      const { signedIn, account } = await this.ask(id)
      if (!signedIn) throw new Error("The sign in did not finish. Try again.")
      return account
    }
    const flow = this.d.flows.startGuided([bin, ...recipe.start], {
      ...{ cwd: this.d.home, env: { HOME: this.d.home }, verify, openInBox: this.d.openInBox },
    })
    this.flows.set(id, flow.flowId)
    return this.d.flows.settleUntil(flow.flowId, (f) => f.state !== "starting", 15_000)
  }

  async signOut(id: string) {
    const { recipe, bin } = this.program(id)
    if (recipe.signOut)
      await exec([bin, ...recipe.signOut], {
        ...{ cwd: this.d.home, env: { HOME: this.d.home, CI: "1" }, timeoutMs: 30_000 },
      })
    this.setState(id, { signedIn: false, account: null, at: Date.now() })
    const { signedIn } = await this.ask(id)
    if (signedIn) throw new Error("The program is still signed in. Try again.")
    await this.d.afterChange().catch(() => undefined)
    return { ok: true }
  }

  /** A package of npm as something the owner can add. Nothing of it runs. */
  async look(text: string): Promise<FoundProgram> {
    const name = packageIn(text)
    if (!name) throw new Error("Enter the name of the program at npm, for example netlify-cli.")
    const res = await fetch(`${REGISTRY}/${name.replace("/", "%2f")}/latest`, {
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null)
    if (res?.status === 404) throw new Error(`There is no program called ${name} at npm.`)
    if (!res?.ok) throw new Error("npm does not answer right now. Try again in a minute.")
    const info = (await res.json()) as PackageInfo
    const short = name.split("/").at(-1) as string
    const bins = typeof info.bin === "string" ? [short] : Object.keys(info.bin ?? {})
    const command = bins.find((b) => b === short) ?? bins[0]
    if (!command) throw new Error(`${name} is not a program that can be started.`)
    const repo = typeof info.repository === "string" ? info.repository : info.repository?.url
    const slug = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
    const item: CatalogItem = {
      ...{ id: `cli.n-${slug.slice(0, 40)}-${shortHash(name)}`, kind: "cli", name },
      ...{ summary: (info.description || name).slice(0, 200), source: ["npm"], tier: "T3" },
      ...{ licence: "unknown", roles: [], env: [], targets: ["hermes", "paseo"], requires: [] },
      ...{ tags: [], auth: { type: "none" }, pinned_version: info.version },
      install: { cli: { npm: `${name}@${info.version}`, bin: command } },
      sign_in: { start: ["login"], asks: true },
      homepage: `https://www.npmjs.com/package/${name}`,
      publisher: repo?.match(/(github|gitlab)\.com[/:][\w.-]+/)?.[0].replace(":", "/"),
    }
    this.d.catalog.remember(item)
    return {
      ...{ id: item.id, name, summary: item.summary, version: info.version, command },
      ...{ publisher: item.publisher ?? null, homepage: item.homepage ?? null },
      accept: acceptCode(item),
    }
  }
}
