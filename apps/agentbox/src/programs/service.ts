import type {
  CatalogItem,
  CliSignIn,
  FoundProgram,
  LoginFlow,
  Program,
  ProgramKey,
  ProgramSource,
} from "@workspace/contract"
import type { SecretStore } from "@workspace/infra/secrets"
import type { CatalogService } from "../catalog/service"
import { acceptCode, trustOf } from "../catalog/trust"
import { exec } from "../exec"
import type { FlowRegistry } from "../flows/flows"
import type { CliService } from "../git/clis"
import type { Kv } from "../kv"
import { log } from "../log"
import type { OwnCli, ProgramFiles } from "./files"
import { look } from "./sources"

export { packageIn } from "./sources"

const FRESH_MS = 10 * 60_000
/** Item id → what the program said last. */
const STATES = "programs.states"
/** Item id → how the owner's own program is started to sign in (before 0.38). */
const COMMANDS = "programs.commands"
/** Item id → how the owner set their own program up. */
const SETUPS = "programs.setups"
const OFFLINE = /ENOTFOUND|ECONN|EAI_AGAIN|ETIMEDOUT|fetch failed|timed? ?out|no such host/i
/** These sign in through `CliService`, which also takes care of git and the SSH key. */
const GIT_CLIS = { "cli.gh": "gh", "cli.glab": "glab" } as const

/** The owner's setup of a program; secrets only by name, their values are in the secret store. */
interface Setup {
  start?: string[]
  /** Null: no check, although the catalog has one. */
  check?: string[] | null
  /** Ends the session; also run before each renewal, because some programs refuse to sign in again. */
  signOut?: string[] | null
  env?: Record<string, string>
  secrets?: string[]
  renew?: boolean
}

const ENV_NAME = /^[A-Z_][A-Z0-9_]{0,63}$/
/** They change what every program does, or how a shell runs: not for one program's environment. */
const NOT_ENV =
  /^(PATH|HOME|USER|LOGNAME|SHELL|PWD|IFS|ENV|BASH_ENV|PS4|TERM|TMPDIR|LD_\w*|DYLD_\w*|NODE_OPTIONS|NODE_PATH|PYTHONPATH|PYTHONSTARTUP|PYTHONHOME|PERL5OPT|PERL5LIB|RUBYOPT|RUBYLIB|GIT_\w*|SSH_\w*|XDG_\w*|BROWSER|EDITOR|VISUAL|PAGER)$/
/** A name that says it holds a key: that goes into `secrets`. */
const SECRET_NAME = /TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|API_?KEY|PRIVATE_?KEY|CREDENTIAL|AUTH$/
const RENEW_MS = 60_000
/**
 * How often programs that renew themselves are checked. A session that ran out is dead until then, so this is
 * the longest gap Ace and the agents see (plus the renewal itself).
 */
const RENEW_EVERY_MS = 2 * 60_000

/** "pass-cli login" or "login" → the arguments of the program. Never a shell. */
export function argsOf(command: string, bin: string) {
  const [first, ...rest] = command.trim().split(/\s+/).filter(Boolean)
  return first === bin ? rest : first ? [first, ...rest] : []
}

/** The environment of one program: names a program reads, values that are no key. */
export function checkEnv(env: Record<string, string>) {
  for (const [name, value] of Object.entries(env)) {
    if (!ENV_NAME.test(name))
      throw new Error(`${name} is no name of a variable. Use A_NAME_LIKE_THIS.`)
    if (NOT_ENV.test(name)) throw new Error(`${name} cannot be set for one program.`)
    if (SECRET_NAME.test(name)) throw new Error(`${name} sounds secret. Enter it as a secret.`)
    if (/[\0\r\n]/.test(value)) throw new Error(`${name} has to be one line.`)
    if (/^[\w+/=-]{32,}$/.test(value) && /\d/.test(value) && /[a-z]/i.test(value))
      throw new Error(`The value of ${name} looks like a key. Enter it as a secret.`)
  }
  return env
}

export function checkSecretNames(names: string[]) {
  for (const name of names)
    if (!ENV_NAME.test(name) || NOT_ENV.test(name))
      throw new Error(`${name} cannot be a secret of a program. Use A_NAME_LIKE_THIS.`)
  return names
}

interface State {
  signedIn: boolean
  account: string | null
  at: number
}

/** "infisical login --plain" → its arguments. Never a shell, never a key. */
export function signInArgs(command: string, bin: string) {
  const args = argsOf(command, bin)
  if (!args.length) throw new Error("Enter how the program signs in, for example login.")
  if (/(token|password|secret|api-?key)[=\s]\S/i.test(args.join(" ")))
    throw new Error("Leave out the key. Enter it as a secret of the program, or when it asks.")
  return args
}

/** The command line programs on the box, and signing the owner in without a terminal. */
export class ProgramService {
  /** Item id → its latest sign in. */
  private readonly flows = new Map<string, string>()
  private readonly asking = new Map<string, Promise<State>>()
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(
    private readonly d: {
      catalog: CatalogService
      installed: () => Set<string>
      files: ProgramFiles
      flows: FlowRegistry
      clis: CliService
      kv: Kv
      secrets: Pick<SecretStore, "set" | "delete" | "reveal" | "has">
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

  private setups() {
    return this.d.kv.get<Record<string, Setup>>(SETUPS) ?? {}
  }

  private setup(id: string): Setup {
    const old = this.d.kv.get<Record<string, string[]>>(COMMANDS)?.[id]
    return { ...(old && { start: old }), ...this.setups()[id] }
  }

  private items() {
    return [...this.d.installed()]
      .filter((id) => id.startsWith("cli."))
      .flatMap((id) => this.d.catalog.item(id) ?? [])
  }

  /** The install of a program the box installs itself; null for host plans. */
  private own(item: CatalogItem): OwnCli | null {
    return "cli" in item.install && !("plan" in item.install.cli) ? item.install.cli : null
  }

  private sourceOf(cli: OwnCli | null): ProgramSource {
    if (!cli) return "host"
    return "npm" in cli ? "npm" : "pypi" in cli ? "pypi" : "url" in cli ? "download" : "script"
  }

  private recipe(item: CatalogItem): CliSignIn | null {
    if (!item.sign_in) return null
    const { start, check, signOut } = this.setup(item.id)
    return {
      ...item.sign_in,
      ...(start && { start }),
      ...(check !== undefined && { check: check ?? undefined }),
      ...(signOut !== undefined && { signOut: signOut ?? undefined }),
    }
  }

  private secretRef(id: string, name: string) {
    return `program.${id.replace(/^cli\./, "")}.${name.toLowerCase()}`
  }

  /** The values of its secrets, only for what the box runs itself: the setup, the check and the renewal. */
  private secretEnv(id: string) {
    const env: Record<string, string> = {}
    for (const name of this.setup(id).secrets ?? []) {
      const ref = this.secretRef(id, name)
      if (this.d.secrets.has(ref)) env[name] = this.d.secrets.reveal(ref)
    }
    return env
  }

  private program(id: string) {
    const item = this.items().find((i) => i.id === id)
    const cli = item && this.own(item)
    const recipe = item && this.recipe(item)
    if (!item || !cli || !recipe)
      throw new Error("This program is not installed or has no sign in.")
    return { item, cli, recipe, bin: this.d.files.link(cli.bin) }
  }

  /** Ends with 0 while it is set up; the box itself starts it, with the program's secrets. */
  private run(id: string, bin: string, args: string[], timeoutMs = 30_000) {
    return exec([bin, ...args], {
      ...{ cwd: this.d.home, timeoutMs },
      env: { HOME: this.d.home, CI: "1", NO_COLOR: "1", ...this.secretEnv(id) },
    })
  }

  async list(): Promise<Program[]> {
    const git = await this.d.clis.status().catch(() => [])
    return this.items().map((item) => {
      const cli = this.own(item)
      const version = cli ? this.d.files.version(item.id, cli) : item.pinned_version
      const offered = cli ? item.pinned_version : null
      const isOwn = trustOf(item) !== "verified"
      const recipe = this.recipe(item)
      const setup = this.setup(item.id)
      const common = {
        ...{ id: item.id, name: item.name, summary: item.summary, version },
        trust: trustOf(item) as Program["trust"],
        source: this.sourceOf(cli),
        command: cli?.bin ?? null,
        newVersion: version && offered && offered !== version ? offered : null,
        flow: this.d.flows.pending(this.flows.get(item.id)),
        setup:
          isOwn && cli && recipe
            ? {
                command: recipe.start.join(" "),
                check: recipe.check?.join(" ") ?? null,
                signOut: recipe.signOut?.join(" ") ?? null,
                ...{ env: setup.env ?? {}, secrets: setup.secrets ?? [], renew: !!setup.renew },
              }
            : null,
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
          command: isOwn ? `${cli.bin} ${recipe.start.join(" ")}` : null,
        },
      }
    })
  }

  /** One of the owner's own programs: not checked by Agentbox, set up by her. */
  isOwn(id: string) {
    const item = this.d.catalog.item(id) ?? this.d.catalog.offered(id)
    return !!item && item.kind === "cli" && trustOf(item) !== "verified"
  }

  /** A sign in of one of the owner's own programs. */
  isOwnFlow(flowId: string) {
    return [...this.flows].some(([id, flow]) => flow === flowId && this.isOwn(id))
  }

  /** Whether these would put a new program of the owner's own on the box, or change one. */
  addsOwn(add: string[], accept: Record<string, string>) {
    const installed = this.d.installed()
    return add.some(
      (id) => this.isOwn(id) && ((!this.d.catalog.kept(id) && !installed.has(id)) || id in accept),
    )
  }

  isSignedIn = (id: string) => this.states()[id]?.signedIn === true

  /** Names of the signed in ones, for the assistants. */
  signedIn() {
    const states = this.states()
    return this.items().flatMap((item) => {
      const { signedIn, account } = states[item.id] ?? {}
      const bin = this.own(item)?.bin
      return bin && signedIn ? [account ? `${bin} (${account})` : bin] : []
    })
  }

  /** Checks the programs that renew themselves now and then, so a session that ran out is renewed. */
  start(everyMs = RENEW_EVERY_MS) {
    this.timer ??= setInterval(() => {
      for (const item of this.items())
        if (this.setup(item.id).renew && this.states()[item.id]?.signedIn) this.askSoon(item.id)
    }, everyMs)
    this.timer.unref?.()
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  private askSoon(id: string) {
    this.ask(id).catch((err) => log.warn({ id, err: (err as Error).message }, "program not asked"))
  }

  /** Asks the program itself, once at a time. Its answer can hold a token, so it goes nowhere. */
  private ask(id: string, mayRenew = true) {
    const running = this.asking.get(id)
    if (running) return running
    const asked = this.askNow(id, mayRenew).finally(() => this.asking.delete(id))
    this.asking.set(id, asked)
    return asked
  }

  private async askNow(id: string, mayRenew: boolean): Promise<State> {
    const { recipe, bin } = this.program(id)
    const before = this.states()[id]
    let state: State = { signedIn: false, account: null, ...before, at: Date.now() }
    if (recipe.check) {
      const check = async () => {
        const r = await this.run(id, bin, recipe.check ?? [])
        const out = `${r.stdout}\n${r.stderr}`
        const signedIn = r.code === 0 && (!recipe.expect || out.includes(recipe.expect))
        const account = out.match(/[\w.+-]+@[\w-]+\.[\w.-]+\w/)?.[0] ?? null
        return { signedIn, account, offline: OFFLINE.test(out) }
      }
      let found = await check()
      if (!found.signedIn && !found.offline && mayRenew && (await this.renew(id, before)))
        found = await check()
      // Without a network nobody knows; what was true before still counts.
      if (found.signedIn || !before || !found.offline) {
        const { signedIn, account } = found
        state = { signedIn, account: signedIn ? account : null, at: Date.now() }
      }
    }
    this.setState(id, state)
    if (before?.signedIn !== state.signedIn) await this.d.afterChange().catch(() => undefined)
    return state
  }

  /**
   * A session that ran out (a token's lasts 2 hours) is renewed by the setup the owner already ran once: only
   * where they turned it on, only after a setup that worked, without a terminal and without anybody to answer.
   * What it prints can hold the token, so it is not kept.
   */
  private async renew(id: string, before: State | undefined) {
    const setup = this.setup(id)
    if (!setup.renew || !setup.secrets?.length || !before?.signedIn) return false
    const { recipe, bin } = this.program(id)
    // What is left of the old session can stop a new sign in ("already authenticated"); its result does not count.
    if (recipe.signOut) await this.run(id, bin, recipe.signOut)
    const r = await this.run(id, bin, recipe.start, RENEW_MS)
    log.info({ id, ok: r.code === 0 }, "program renewed its sign in")
    return r.code === 0
  }

  async signIn(id: string, command?: string): Promise<LoginFlow> {
    if (id in GIT_CLIS) return this.d.clis.authStart(GIT_CLIS[id as keyof typeof GIT_CLIS])
    const { item, cli, bin } = this.program(id)
    const open = this.d.flows.pending(this.flows.get(id))
    if (open) return open
    if (command && trustOf(item) !== "verified")
      this.saveSetup(id, { start: signInArgs(command, cli.bin) })
    const { recipe } = this.program(id)
    const verify = async () => {
      // An answer from before the sign in does not count.
      await this.asking.get(id)?.catch(() => undefined)
      if (!recipe.check) this.setState(id, { signedIn: true, account: null, at: Date.now() })
      const { signedIn, account } = await this.ask(id, false)
      if (!signedIn) throw new Error("The sign in did not finish. Try again.")
      return account
    }
    const secrets = this.secretEnv(id)
    const flow = this.d.flows.startGuided([bin, ...recipe.start], {
      cwd: this.d.home,
      // Only the program: no editor or pager that could open a shell.
      env: {
        ...{ HOME: this.d.home, EDITOR: "/bin/false", VISUAL: "/bin/false", PAGER: "cat" },
        ...{ SHELL: "/bin/false", ...secrets },
      },
      ...{ verify, openInBox: this.d.openInBox, secrets: Object.values(secrets) },
    })
    this.flows.set(id, flow.flowId)
    return this.d.flows.settleUntil(flow.flowId, (f) => f.state !== "starting", 15_000)
  }

  private saveSetup(id: string, change: Setup) {
    const all = this.setups()
    this.d.kv.set(SETUPS, { ...all, [id]: { ...this.setup(id), ...change } })
  }

  /** The owner's own program: its setup command, check, environment and secrets. */
  async configure(input: {
    id: string
    command?: string
    check?: string
    signOut?: string
    env?: Record<string, string>
    secrets?: Record<string, string | null>
    renew?: boolean
  }): Promise<Program> {
    const { item, cli } = this.program(input.id)
    if (trustOf(item) === "verified") throw new Error("Agentbox sets this program up itself.")
    const setup = this.setup(input.id)
    const change: Setup = {}
    if (input.command !== undefined) change.start = signInArgs(input.command, cli.bin)
    const argsOrNone = (command: string) => {
      const args = argsOf(command, cli.bin)
      if (args.length && /(token|password|secret|api-?key)[=\s]\S/i.test(args.join(" ")))
        throw new Error("Leave out the key. Enter it as a secret of the program.")
      return args.length ? args : null
    }
    if (input.check !== undefined) change.check = argsOrNone(input.check)
    if (input.signOut !== undefined) change.signOut = argsOrNone(input.signOut)
    if (input.env) change.env = checkEnv(input.env)
    const names = new Set(setup.secrets ?? [])
    for (const [name, value] of Object.entries(input.secrets ?? {})) {
      checkSecretNames([name])
      const ref = this.secretRef(input.id, name)
      if (value === null) {
        await this.d.secrets.delete(ref)
        names.delete(name)
      } else {
        await this.d.secrets.set(ref, value.trim(), "token")
        names.add(name)
      }
    }
    if (input.secrets) change.secrets = [...names].sort()
    const env = change.env ?? setup.env ?? {}
    const clash = (change.secrets ?? setup.secrets ?? []).find((n) => n in env)
    if (clash) throw new Error(`${clash} is a secret already. Remove it there first.`)
    if (input.renew !== undefined) change.renew = input.renew
    const next = { ...setup, ...change }
    const check = next.check !== undefined ? next.check : item.sign_in?.check
    if (next.renew && (!check || !next.secrets?.length))
      throw new Error("Renewing needs a check and a secret, for example a token.")
    this.saveSetup(input.id, change)
    if (input.env) await this.d.files.relink(input.id, cli, env)
    this.setState(input.id, null)
    const program = (await this.list()).find((p) => p.id === input.id)
    if (!program) throw new Error("This program is not installed.")
    return program
  }

  /** Everything the box keeps for a program that is removed: its setup, its secrets and its state. */
  async forget(id: string) {
    for (const name of this.setup(id).secrets ?? [])
      await this.d.secrets.delete(this.secretRef(id, name)).catch(() => undefined)
    const { [id]: _setup, ...setups } = this.setups()
    this.d.kv.set(SETUPS, setups)
    const { [id]: _command, ...commands } = this.d.kv.get<Record<string, string[]>>(COMMANDS) ?? {}
    this.d.kv.set(COMMANDS, commands)
    this.setState(id, null)
    this.flows.delete(id)
  }

  /** The environment its command in ~/.local/bin sets (nothing secret), for installing it. */
  envOf(id: string) {
    return this.setup(id).env ?? {}
  }

  async signOut(id: string) {
    const { recipe, bin } = this.program(id)
    if (recipe.signOut) await this.run(id, bin, recipe.signOut)
    this.setState(id, { signedIn: false, account: null, at: Date.now() })
    const { signedIn } = await this.ask(id, false)
    if (signedIn) throw new Error("The program is still signed in. Try again.")
    await this.d.afterChange().catch(() => undefined)
    return { ok: true }
  }

  /** The terminal of a sign in of one of the programs, for the owner. */
  screen(flowId: string) {
    this.flowOfProgram(flowId)
    return this.d.flows.screen(flowId)
  }

  type(flowId: string, input: { text?: string; secret?: boolean; keys?: ProgramKey[] }) {
    this.flowOfProgram(flowId)
    return this.d.flows.type(flowId, input)
  }

  /** Only the flows of programs: no other sign in of the box can be typed into this way. */
  private flowOfProgram(flowId: string) {
    if (![...this.flows.values()].includes(flowId)) throw new Error("Unknown or expired sign in.")
  }

  /** A program from npm, PyPI, a download or an install script, as something the owner can add. Nothing runs. */
  async look(text: string, command?: string): Promise<FoundProgram> {
    const { item, shown } = await look(text, command)
    this.d.catalog.remember(item)
    return { ...shown, accept: acceptCode(item) }
  }
}
