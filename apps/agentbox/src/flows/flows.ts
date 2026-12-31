import type { LoginFlow, ProgramKey, ProgramScreen } from "@workspace/contract"
import { childEnv } from "../exec"
import { log } from "../log"
import { isLoopback, Screen, signInCode, signInPage } from "./screen"

const ESC = String.fromCharCode(27)
const BEL = String.fromCharCode(7)
// CSI, OSC (incl. OSC 8 hyperlinks), DCS/APC/PM/SOS strings, two-byte escapes, and CR.
const ANSI = new RegExp(
  [
    `${ESC}\\[[0-?]*[ -/]*[@-~]`,
    `${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)`,
    `${ESC}[PX^_][^${ESC}]*${ESC}\\\\`,
    `${ESC}[@-Z\\\\-_]`,
    "\r",
  ].join("|"),
  "g",
)

/** Replies to terminal queries: cursor position (DSR), background colour (OSC 11), device attributes. */
const TERMINAL_ANSWERS: [string, string][] = [
  [`${ESC}[6n`, `${ESC}[1;1R`],
  [`${ESC}]11;?`, `${ESC}]11;rgb:0000/0000/0000${ESC}\\`],
  [`${ESC}[c`, `${ESC}[?62;22c`],
]

/** Strips ANSI escape sequences and carriage returns from PTY output. */
export function stripAnsi(s: string) {
  return s.replace(ANSI, "")
}

export interface FlowParser {
  /** Extracts what the UI needs from the accumulated (ANSI-stripped) output. */
  parse(output: string): { url?: string; code?: string; needsPaste?: boolean }
  /** Prompts to answer automatically, e.g. "Press Enter to open github.com in your browser". */
  autoAnswers?: { match: RegExp; send: string }[]
  /** Runs after a successful exit; returns the signed-in user. */
  verify?: () => Promise<string | null>
  /** Turns a failed login into a sentence for the user; without it the last output lines are shown. */
  explain?: (output: string, pasted: boolean) => string
}

interface Entry {
  flow: LoginFlow
  proc: ReturnType<typeof Bun.spawn> | null
  output: string
  answered: Set<number>
  /** The user's code was typed in; the CLI is checking it. */
  pasted: boolean
  onDone?: (flow: LoginFlow) => Promise<void> | void
  timer: ReturnType<typeof setTimeout>
  /** Only of a program whose questions the owner answers. */
  guided?: {
    screen: Screen
    answered: string | null
    secrets: string[]
    look: () => void
    /** How the terminal looked when the program ended. */
    last?: ReturnType<Screen["view"]>
  }
}

const KEYS: Record<ProgramKey, string> = {
  enter: "\r",
  tab: "\t",
  escape: ESC,
  backspace: "\x7f",
  space: " ",
  up: `${ESC}[A`,
  down: `${ESC}[B`,
  right: `${ESC}[C`,
  left: `${ESC}[D`,
  "ctrl-c": "\x03",
  "ctrl-d": "\x04",
}

const FLOW_TTL_MS = 15 * 60 * 1000
/** A program that has been quiet for this long waits for something. */
const QUIET_MS = 500
/** One that turns a spinner is never quiet. */
const BUSY_MS = 1500
/** A question still there after its answer was not answered well: it is asked again. */
const AGAIN_MS = 8000

/**
 * Interactive CLI logins (claude, gh, glab) driven in a PTY. The UI polls `flows.get`; only
 * the URL and the one-time code leave this process, never the raw transcript.
 */
export class FlowRegistry {
  private readonly flows = new Map<string, Entry>()

  start(
    argv: string[],
    parser: FlowParser,
    opts: { env?: Record<string, string | undefined>; cwd?: string; onDone?: Entry["onDone"] } = {},
  ): LoginFlow {
    const flowId = crypto.randomUUID()
    const flow: LoginFlow = {
      flowId,
      url: null,
      code: null,
      needsPaste: false,
      state: "starting",
      message: null,
      user: null,
    }
    const entry: Entry = {
      flow,
      proc: null,
      output: "",
      answered: new Set(),
      pasted: false,
      onDone: opts.onDone,
      timer: setTimeout(() => this.expire(flowId), FLOW_TTL_MS),
    }
    this.flows.set(flowId, entry)
    const decoder = new TextDecoder()
    entry.proc = Bun.spawn(argv, {
      cwd: opts.cwd,
      env: childEnv({ TERM: "xterm-256color", BROWSER: "/bin/true", ...opts.env }),
      terminal: {
        cols: 200,
        rows: 50,
        data: (term, data) => {
          const raw = decoder.decode(data, { stream: true })
          // gh/glab wait ~5 s for answers to terminal queries before printing anything.
          for (const [query, answer] of TERMINAL_ANSWERS)
            if (raw.includes(query)) term.write(answer)
          entry.output += stripAnsi(raw)
          if (entry.output.length > 64_000) entry.output = entry.output.slice(-32_000)
          this.onOutput(entry, parser)
        },
      },
    })
    void entry.proc.exited.then((code) => this.onExit(entry, parser, code))
    return { ...flow }
  }

  /**
   * The sign in of any command line program: what it shows in its terminal becomes a page to open, a
   * code and questions with answers to pick or type. `openInBox` gets pages that answer to the box.
   */
  startGuided(
    argv: string[],
    opts: {
      env?: Record<string, string | undefined>
      cwd?: string
      verify: () => Promise<string | null>
      openInBox: (url: string) => Promise<unknown>
      /** Values in `env` that are secret: never shown, also not in a message. */
      secrets?: string[]
    },
  ): LoginFlow {
    const flowId = crypto.randomUUID()
    const flow: LoginFlow = {
      ...{ flowId, url: null, code: null, needsPaste: false, question: null, inBox: false },
      ...{ state: "starting", message: null, user: null },
    }
    const screen = new Screen((data) => entry.proc?.terminal?.write(data))
    const guided: NonNullable<Entry["guided"]> = {
      ...{ screen, answered: null, secrets: [...(opts.secrets ?? [])], look: () => look() },
    }
    const entry: Entry = {
      ...{ flow, guided, proc: null, output: "", answered: new Set(), pasted: false },
      timer: setTimeout(() => this.expire(flowId), FLOW_TTL_MS),
    }
    this.flows.set(flowId, entry)
    let quiet: ReturnType<typeof setTimeout> | undefined
    let entered: string | null = null
    let lookedAt = Date.now()
    const look = () => {
      lookedAt = Date.now()
      const isOver = flow.state !== "starting" && flow.state !== "waiting"
      if (isOver || entry.proc?.exitCode !== null) return
      const { text, waitsForEnter } = screen
      if (waitsForEnter && waitsForEnter !== entered) {
        entered = waitsForEnter
        entry.proc?.terminal?.write("\r")
      }
      const url = signInPage(text)
      if (url && url !== flow.url) {
        flow.url = url
        flow.inBox = isLoopback(url)
        if (flow.inBox) void opts.openInBox(url)
      }
      flow.code = signInCode(text, url)
      const asked = waitsForEnter ? null : screen.question
      flow.question = asked?.id === guided.answered ? null : asked
      flow.state = flow.url || flow.question ? "waiting" : "starting"
    }
    entry.proc = Bun.spawn(argv, {
      cwd: opts.cwd,
      env: childEnv({ TERM: "xterm-256color", BROWSER: "/bin/true", ...opts.env }),
      terminal: {
        ...{ cols: Screen.COLS, rows: Screen.ROWS },
        data: (_, data) => {
          void screen.write(new Uint8Array(data)).then(() => {
            clearTimeout(quiet)
            quiet = setTimeout(
              look,
              Math.min(QUIET_MS, Math.max(0, lookedAt + BUSY_MS - Date.now())),
            )
          })
        },
      },
    })
    void entry.proc.exited.then(async (code) => {
      clearTimeout(quiet)
      // What it said last is in the terminal by now.
      await Bun.sleep(50)
      entry.output = this.mask(guided, screen.text)
      guided.last = screen.view()
      flow.question = null
      if (flow.state === "waiting") flow.state = "starting"
      await this.onExit(entry, { parse: () => ({}), verify: opts.verify }, code)
      screen.dispose()
    })
    return { ...flow }
  }

  /** Answers the question a guided sign in shows right now. */
  answer(
    flowId: string,
    input: { question: string; option?: number; text?: string; more?: boolean },
  ): LoginFlow {
    const { flow, guided, proc } = this.require(flowId)
    const { question } = flow
    if (!guided || !question || question.id !== input.question)
      throw new Error("This question is over. Look at the next one.")
    const { option, text, more } = input
    const last = question.options.length - 1
    if (more) proc?.terminal?.write(guided.screen.keysFor(last + 1, true))
    else if (question.options.length) {
      if (option === undefined || option > last) throw new Error("Pick one of the answers.")
      proc?.terminal?.write(guided.screen.keysFor(option))
    } else {
      // One line: a line break inside would answer the next question, too.
      const line = (text ?? "").replace(/[\r\n]+/g, "").trim()
      if (line.length > 3) guided.secrets.push(line)
      proc?.terminal?.write(`${line}\r`)
    }
    guided.answered = question.id
    setTimeout(
      () => {
        if (guided.answered !== question.id) return
        guided.answered = null
        guided.look()
      },
      more ? QUIET_MS * 2 : AGAIN_MS,
    )
    flow.question = null
    flow.state = "starting"
    return { ...flow }
  }

  private mask(guided: NonNullable<Entry["guided"]>, text: string) {
    return guided.secrets.reduce((all, s) => (s ? all.replaceAll(s, "•••") : all), text)
  }

  /** The terminal of a guided sign in, as it looks now, without what was secret. */
  screen(flowId: string): ProgramScreen {
    const { flow, guided } = this.require(flowId)
    if (!guided) throw new Error("This sign in has no screen.")
    const view = guided.last ?? guided.screen.view()
    const lines = view.lines.map((l) => this.mask(guided, l))
    return { flowId, state: flow.state, lines, cursor: view.cursor }
  }

  /**
   * Types into the terminal of a guided sign in, for questions the screen rules do not read: only into the
   * program that was started there, never into a shell.
   */
  async type(flowId: string, input: { text?: string; secret?: boolean; keys?: ProgramKey[] }) {
    const { flow, guided, proc } = this.require(flowId)
    if (!guided) throw new Error("This sign in has no screen.")
    if (flow.state !== "starting" && flow.state !== "waiting")
      throw new Error("This sign in has already ended.")
    const text = (input.text ?? "").replace(/[\r\n]+/g, "")
    if (input.secret && text) guided.secrets.push(text)
    if (text) proc?.terminal?.write(text)
    for (const key of input.keys ?? []) proc?.terminal?.write(KEYS[key])
    // What was asked is the owner's to answer now; the program shows the next screen.
    flow.question = null
    await Bun.sleep(300)
    guided.look()
    return this.screen(flowId)
  }

  /** A sign in that happens in a browser alone. It ends with `finish` or after its time. */
  startInBrowser(url: string) {
    const flowId = crypto.randomUUID()
    const flow: LoginFlow = {
      ...{ flowId, url, code: null, needsPaste: false },
      ...{ state: "waiting", message: null, user: null },
    }
    const timer = setTimeout(() => this.expire(flowId), FLOW_TTL_MS)
    this.flows.set(flowId, {
      ...{ flow, timer, proc: null, output: "", pasted: false },
      answered: new Set(),
    })
    const finish = (error: string | null) => {
      if (flow.state !== "waiting") return
      flow.message = error
      flow.state = error ? "error" : "done"
    }
    return { flow: { ...flow }, finish }
  }

  private onOutput(entry: Entry, parser: FlowParser) {
    const found = parser.parse(entry.output)
    if (found.url) entry.flow.url = found.url
    if (found.code) entry.flow.code = found.code
    if (found.needsPaste !== undefined) entry.flow.needsPaste = found.needsPaste
    if (entry.flow.state === "starting" && !entry.pasted && (entry.flow.url || entry.flow.code))
      entry.flow.state = "waiting"
    parser.autoAnswers?.forEach((a, i) => {
      if (!entry.answered.has(i) && a.match.test(entry.output)) {
        entry.answered.add(i)
        entry.proc?.terminal?.write(a.send)
      }
    })
  }

  /** `done` comes last, so whoever sees it also sees what `onDone` set up. */
  private async onExit(entry: Entry, parser: FlowParser, code: number) {
    const { flow } = entry
    if (flow.state === "cancelled") return
    if (code !== 0) {
      const tail = entry.output.trim().split("\n").filter(Boolean).slice(-3).join(" ")
      flow.message =
        parser.explain?.(entry.output, entry.pasted) ??
        (tail ? tail.slice(0, 400) : `exited with ${code}`)
      flow.state = "error"
      log.warn({ code }, "login flow failed")
      return
    }
    try {
      flow.user = (await parser.verify?.()) ?? flow.user
      await entry.onDone?.(flow)
      if (entry.flow.state !== "cancelled") flow.state = "done"
    } catch (err) {
      flow.message = (err as Error).message
      flow.state = "error"
    }
  }

  /** Types text into the flow's terminal (paste codes). */
  write(flowId: string, text: string) {
    const entry = this.require(flowId)
    if (entry.flow.state !== "waiting" && entry.flow.state !== "starting")
      throw new Error("This sign in has already ended. Get a new link.")
    entry.pasted = true
    entry.flow.state = "starting"
    entry.proc?.terminal?.write(text)
  }

  /** Waits until the flow leaves the waiting state or `ms` passes. */
  settle(flowId: string, ms: number) {
    return this.settleUntil(flowId, (f) => ["done", "error", "cancelled"].includes(f.state), ms)
  }

  /** Waits until `done(flow)` holds or `ms` passes, then returns the flow. */
  async settleUntil(flowId: string, done: (flow: LoginFlow) => boolean, ms: number) {
    const until = Date.now() + ms
    while (Date.now() < until && !done(this.require(flowId).flow)) await Bun.sleep(200)
    return this.get(flowId)
  }

  get(flowId: string): LoginFlow {
    return { ...this.require(flowId).flow }
  }

  /** The flow while it still waits for the user, otherwise null. */
  pending(flowId: string | undefined): LoginFlow | null {
    const flow = flowId ? this.flows.get(flowId)?.flow : undefined
    return flow?.state === "starting" || flow?.state === "waiting" ? { ...flow } : null
  }

  cancel(flowId: string) {
    const entry = this.flows.get(flowId)
    if (!entry) return { ok: false }
    entry.flow.state = "cancelled"
    entry.proc?.kill("SIGTERM")
    // glab ignores SIGTERM/SIGINT while it waits for authorization.
    setTimeout(() => {
      if (entry.proc && entry.proc.exitCode === null) entry.proc.kill("SIGKILL")
    }, 2000)
    return { ok: true }
  }

  private require(flowId: string) {
    const entry = this.flows.get(flowId)
    if (!entry) throw new Error("Unknown or expired login flow")
    return entry
  }

  private expire(flowId: string) {
    const entry = this.flows.get(flowId)
    if (!entry) return
    if (entry.flow.state === "waiting" || entry.flow.state === "starting")
      entry.proc?.kill("SIGTERM")
    this.flows.delete(flowId)
  }

  stop() {
    for (const id of [...this.flows.keys()]) this.cancel(id)
  }
}
