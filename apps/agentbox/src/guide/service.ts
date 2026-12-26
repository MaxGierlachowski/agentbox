import { randomUUID } from "node:crypto"
import type { GuideItem, GuideState, OnboardingStep, PlannedStep } from "@workspace/contract"
import type { Kv } from "../kv"
import { log } from "../log"
import answerPrompt from "./answer-prompt.md" with { type: "text" }
import prompt from "./prompt.md" with { type: "text" }

const KEY = "guide"
const EXPIRED = "expired"
const INTERRUPTED = "[Setup screen] Interrupted by a restart. Check the state and continue."

type Answer = Extract<GuideItem, { kind: "assistant" }>

interface Stored {
  sessionId: string
  items: GuideItem[]
  /** Message of the turn that is running or failed; null once it was answered. */
  open?: string | null
  /** Messages that arrived while a turn was running. */
  queue?: string[]
  /** Screens that follow the open one; missing while no plan runs. */
  plan?: PlannedStep[]
  /** Ace planned the questions once. */
  planned?: boolean
  /** The app leads through the setup, Ace only answers (the last message said so). */
  answerOnly?: boolean
}

export interface GuideDeps {
  kv: Kv
  /** Hermes' API server key (from its .env); null while Hermes is not set up. */
  apiKey: () => string | null
  owner: () => { name: string; language: string }
  /** Name of the template the box was ordered with. */
  template?: string
  /** Questions for the owner's work, when Ace goes on without having planned any. */
  defaultPlan?: () => PlannedStep[]
  /** Current setup facts for the prompt (see describeState). */
  describe: (greeting: string) => Promise<string>
  baseUrl?: string
  fetch?: typeof fetch
  /** Removes secrets from text shown to the owner. */
  redact?: (text: string) => string
  /** How long a restarting Hermes is waited for, and how often it is tried. */
  restartMs?: number
  retryMs?: number
}

/** The answer stopped halfway: Hermes went away while it was working on the turn. */
class Interrupted extends Error {}

/** The setup guide: a chat with Hermes through its OpenAI compatible API server (streamed). */
export class GuideService {
  private state: Stored
  private busy = false
  private restarting = false
  /** The reply being streamed; a tool line, a request or a screen starts a new one. */
  private answer: Answer | null = null
  /** Approval item id → Hermes run id, for answering it. */
  private runs = new Map<string, string>()

  constructor(private readonly deps: GuideDeps) {
    this.state = deps.kv.get<Stored>(KEY) ?? { sessionId: newSession(), items: [] }
    // A restart of agentbox ended the turn that was running.
    this.settle()
    if (this.state.open && !this.state.items.some((i) => i.kind === "error"))
      this.fail(this.text("The setup was interrupted.", "Die Einrichtung wurde unterbrochen."))
  }

  get(): GuideState {
    const redact = this.deps.redact ?? ((t: string) => t)
    const items = this.state.items.map((i) =>
      "text" in i ? { ...i, text: redact(i.text) } : i,
    ) as GuideItem[]
    const left = this.state.plan ? this.state.plan.length + 1 : 0
    return { items, left, busy: this.busy, restarting: this.restarting }
  }

  /** Says hello right away; the model is first asked when the owner answers. */
  start(): GuideState {
    if (!this.state.items.length) {
      this.push({ id: randomUUID(), kind: "assistant", text: this.greeting() })
      // With a template the work is known already: straight to the questions.
      if (this.deps.template) this.planDefault()
    }
    return this.get()
  }

  send(text: string, { note = false, answerOnly = false } = {}): GuideState {
    if (!note && looksLikeKey(text))
      throw new Error(
        this.text(
          "That looks like a key. Enter it in the AI or Apps and services form, never in the chat.",
          "Das sieht nach einem Schlüssel aus. Gib ihn nur im passenden Formular ein, nie im Chat.",
        ),
      )
    this.state.answerOnly = answerOnly
    for (const item of this.state.items)
      if (!note && item.kind === "question" && !item.answer) item.answer = text
    this.push({ id: randomUUID(), kind: note ? "note" : "user", text })
    this.state.queue = [...(this.state.queue ?? []), note ? `[Setup screen] ${text}` : text]
    this.save()
    if (!this.busy) void this.work()
    return this.get()
  }

  /** Runs the failed turn again. */
  retry(): GuideState {
    if (!this.busy && this.state.open) void this.work()
    return this.get()
  }

  /** Refuses what Ace tries on his own while he should only answer. */
  mayAct() {
    if (this.busy && this.state.answerOnly)
      throw new Error("The app leads through the setup. Only answer the owner, start nothing.")
  }

  ask(q: { text: string; options: string[]; multi: boolean }) {
    this.push({ id: randomUUID(), kind: "question", ...q, answer: null })
    return { ok: true }
  }

  plan(steps: PlannedStep[]) {
    this.state.planned = true
    this.state.plan = [...steps]
    this.nextPlanned()
    return { ok: true }
  }

  private planDefault() {
    const steps = this.deps.defaultPlan?.() ?? []
    if (steps.length) this.plan(steps)
    return steps.length > 0
  }

  private nextPlanned() {
    const next = this.state.plan?.shift()
    if (!next) {
      this.state.plan = undefined
      return this.save()
    }
    this.push({ id: randomUUID(), kind: "assistant", text: next.say })
    this.show(next.step)
  }

  show(step: OnboardingStep) {
    // The last screen comes after the questions.
    if (step === "apply" && !this.state.planned && this.planDefault()) return { ok: true }
    // One open screen per step: an older one of the same step folds away.
    for (const item of this.state.items)
      if (item.kind === "panel" && item.step === step) item.done = true
    this.push({ id: randomUUID(), kind: "panel", step, done: false })
    return { ok: true }
  }

  close(id: string, note: string): GuideState {
    const item = this.state.items.find((i) => i.id === id)
    if (item?.kind !== "panel") throw new Error("No such setup screen")
    if (item.done) return this.get()
    item.done = true
    if (!this.state.plan) return this.send(note, { note: true })
    // The next question does not wait for the model; it reads the result from the state.
    this.push({ id: randomUUID(), kind: "note", text: note })
    this.nextPlanned()
    return this.get()
  }

  async approve(id: string, choice: string): Promise<GuideState> {
    const item = this.state.items.find((i) => i.id === id)
    if (item?.kind !== "approval" || item.answer) throw new Error("Nothing to answer")
    if (!item.choices.includes(choice)) throw new Error(`Choose one of: ${item.choices.join(", ")}`)
    const runId = this.runs.get(id)
    const res = runId
      ? await this.request(`/v1/runs/${encodeURIComponent(runId)}/approval`, { choice })
      : null
    if (res && !res.ok && res.status !== 404)
      throw new Error(`Ace did not take the answer (HTTP ${res.status})`)
    item.answer = res?.ok ? choice : EXPIRED
    this.save()
    return this.get()
  }

  reset(): GuideState {
    if (this.busy) throw new Error("Wait until Ace has answered")
    this.state = { sessionId: newSession(), items: [] }
    this.save()
    return this.get()
  }

  private text(english: string, german: string) {
    return this.deps.owner().language === "German" ? german : english
  }

  private greeting() {
    const first = this.state.items[0]
    if (first?.kind === "assistant") return first.text
    const { name, language } = this.deps.owner()
    return greet(name, language, this.deps.template)
  }

  private push(item: GuideItem) {
    if (
      item.kind === "tool" ||
      item.kind === "approval" ||
      item.kind === "panel" ||
      item.kind === "question"
    )
      this.answer = null
    this.state.items.push(item)
    this.save()
  }

  private save() {
    this.deps.kv.set(KEY, this.state)
  }

  private fail(text: string) {
    this.push({ id: randomUUID(), kind: "error", text })
  }

  /** Nothing runs any more: tool lines are done, open requests can no longer be answered. */
  private settle() {
    for (const item of this.state.items) {
      if (item.kind === "tool") item.status = "done"
      if (item.kind === "approval" && !item.answer && !this.runs.has(item.id)) item.answer = EXPIRED
    }
  }

  /** Whether Ace is up and answers; not while the box is being built or Ace restarts. */
  async reachable() {
    const signal = AbortSignal.timeout(2000)
    const answer = await this.call("/health", { signal }).catch(() => null)
    return answer?.ok ?? false
  }

  private async call(path: string, init: RequestInit) {
    const { baseUrl = "http://127.0.0.1:8642" } = this.deps
    return (this.deps.fetch ?? fetch)(`${baseUrl}${path}`, init)
  }

  private request(path: string, body: unknown, headers: Record<string, string> = {}) {
    const key = this.deps.apiKey()
    if (!key) throw new Error("Ace is not set up yet")
    return this.call(path, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}`, ...headers },
      body: JSON.stringify(body),
    })
  }

  /** Answers what is open and queued, turn by turn, until nothing is left or a turn fails. */
  private async work() {
    this.busy = true
    // An earlier failure is handled now: its message goes out again with the new ones.
    this.state.items = this.state.items.filter((i) => i.kind !== "error")
    try {
      while (this.state.open || this.state.queue?.length) {
        const message = [this.state.open, ...(this.state.queue ?? [])].filter(Boolean).join("\n\n")
        this.state.open = message
        this.state.queue = []
        this.save()
        await this.turn(message)
        this.state.open = null
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      log.warn({ err: reason.slice(0, 200) }, "setup guide turn failed")
      this.fail(this.text(...explain(reason)))
    } finally {
      this.settle()
      this.busy = false
      this.restarting = false
      this.save()
    }
  }

  /**
   * One turn: streams Hermes' answer into the transcript. A restart in the middle does not repeat
   * the message, since part of it may be done already: Hermes is asked to check and go on.
   */
  private async turn(message: string) {
    try {
      await this.stream(message)
    } catch (err) {
      if (!(err instanceof Interrupted)) throw err
      this.runs.clear()
      this.settle()
      if (this.answer) this.answer.text += " …"
      this.state.open = `${INTERRUPTED} The last message was: ${message}`
      this.save()
      await this.stream(this.state.open)
    }
  }

  private async stream(message: string) {
    this.answer = null
    const res = await this.deliver(message)
    if (!res.ok || !res.body)
      throw new Error(`HTTP ${res.status} ${(await res.text().catch(() => "")).slice(0, 500)}`)
    let done = false
    try {
      for await (const frame of sseFrames(res.body)) {
        if (frame.data === "[DONE]") done = true
        else this.apply(frame)
      }
    } catch (err) {
      if (err instanceof TurnFailed) throw err
      throw new Interrupted((err as Error).message)
    }
    if (!done) throw new Interrupted("The answer stopped halfway")
  }

  /** Sends the message; while Hermes restarts (refused, or 503 as it drains) it is sent again. */
  private async deliver(message: string) {
    const until = Date.now() + (this.deps.restartMs ?? 90_000)
    const state = await this.deps.describe(this.greeting())
    const system = this.state.answerOnly ? answerPrompt : prompt
    for (;;) {
      let problem = "HTTP 503"
      try {
        const res = await this.request(
          "/v1/chat/completions",
          {
            stream: true,
            messages: [
              { role: "system", content: system.replace("{{STATE}}", () => state) },
              { role: "user", content: message },
            ],
          },
          { "X-Hermes-Session-Id": this.state.sessionId },
        )
        if (res.status !== 503) {
          this.restarting = false
          return res
        }
      } catch (err) {
        if (!this.deps.apiKey()) throw err
        // Only a refused connection is sure not to have delivered the message.
        if (!isRefused(err)) throw new Interrupted((err as Error).message)
        problem = (err as Error).message
      }
      if (Date.now() >= until) throw new Error(problem)
      this.restarting = true
      await Bun.sleep(this.deps.retryMs ?? 1000)
    }
  }

  private apply({ event, data }: { event: string; data: string }) {
    const json = JSON.parse(data) as Record<string, unknown>
    if (event === "hermes.tool.progress") return this.toolProgress(json)
    if (event === "approval.request") {
      const id = randomUUID()
      this.runs.set(id, String(json.run_id))
      return this.push({
        id,
        kind: "approval",
        command: String(json.command ?? json.description ?? ""),
        choices: (json.choices as string[] | undefined) ?? ["once", "deny"],
        answer: null,
      })
    }
    if (event !== "message") return
    const choice = (
      json.choices as { delta?: { content?: string }; finish_reason?: string }[] | undefined
    )?.[0]
    const text = choice?.delta?.content
    if (text) {
      if (!this.answer) {
        this.answer = { id: randomUUID(), kind: "assistant", text: "" }
        this.state.items.push(this.answer)
      }
      this.answer.text += text
    }
    const error = (json.error as { message?: string } | undefined)?.message
    if (error || choice?.finish_reason === "error") {
      // Hermes also streams the raw provider error as if it were an answer.
      const raw = this.answer?.text ?? ""
      if (RAW_ERROR.test(raw)) this.state.items = this.state.items.filter((i) => i !== this.answer)
      throw new TurnFailed(error ?? raw)
    }
  }

  private toolProgress(json: Record<string, unknown>) {
    const id = String(json.toolCallId ?? "")
    const existing = this.state.items.find((i) => i.kind === "tool" && i.id === id)
    if (json.status === "completed") {
      if (existing?.kind === "tool") existing.status = "done"
      return this.save()
    }
    if (existing) return
    const label = toolLabel(String(json.label ?? json.tool ?? ""))
    const last = this.state.items.at(-1)
    // The same work in a row stays one line.
    if (last?.kind === "tool" && last.label === label)
      Object.assign(last, { id, status: "running" })
    else this.push({ id, kind: "tool", label, status: "running" })
  }
}

/** Hermes answered that the turn failed (as opposed to going away). */
class TurnFailed extends Error {}

const RAW_ERROR = /^\s*(API call failed|Error:|HTTP \d{3})/i

const newSession = () => `agentbox-setup-${randomUUID()}`

function greet(name: string, language: string, template?: string) {
  const first = name.trim().split(/\s+/)[0]
  if (template)
    return language === "German"
      ? `Hi${first ? ` ${first}` : ""}, ich bin Ace! Deine Box ist für "${template}" vorbereitet, die passenden Werkzeuge installiere ich gerade. Ein paar kurze Fragen noch, dann passt alles zu dir.`
      : `Hi${first ? ` ${first}` : ""}, I'm Ace! Your box is prepared for "${template}", and I'm installing the right tools now. A few short questions, and everything fits you.`
  if (language === "German")
    return `Hi${first ? ` ${first}` : ""}, ich bin Ace! Ich bin dein Assistent auf dieser Box. Woran arbeitest du? Ein Satz reicht. Danach stelle ich dir ein paar kurze Fragen und richte alles passend für dich ein.`
  return `Hi${first ? ` ${first}` : ""}, I'm Ace! I'm your assistant on this box. What do you work on? One sentence is enough. Then I ask you a few short questions and set everything up for you.`
}

const TOOL_LABELS: [RegExp, string][] = [
  [/toolkit\.apply/, "Starting the install"],
  [/onboarding\.save/, "Saving your setup"],
  [/catalog\.(suggest|search)/, "Choosing your tools"],
  [/guide\.(show|plan|ask)/, "Preparing the next question"],
  [/\.(get|list|status)\b/, "Checking your box"],
]

/** Plain words instead of the command line. */
const toolLabel = (command: string) =>
  TOOL_LABELS.find(([re]) => re.test(command))?.[1] ?? "Working on your box"

/** What went wrong in words the owner can act on, in English and German. */
function explain(reason: string): [string, string] {
  if (/usage.?limit|rate.?limit|quota|insufficient|credit|billing|\b(402|429)\b/i.test(reason))
    return [
      "Your AI plan has reached its limit. Wait for it to reset, or switch the model.",
      "Dein KI Tarif hat sein Limit erreicht. Warte, bis es zurückgesetzt wird, oder wechsle das Modell.",
    ]
  if (/\b(401|403)\b|unauthori[sz]ed|authentication|invalid.{0,20}key|expired/i.test(reason))
    return [
      "Your AI did not accept the sign-in or key. Check your AI connection, then try again.",
      "Deine KI hat die Anmeldung oder den Schlüssel nicht angenommen. Prüfe die Verbindung und versuch es noch einmal.",
    ]
  return [
    "Ace could not answer. Try again in a moment, or check your AI connection.",
    "Ace konnte nicht antworten. Versuch es gleich noch einmal oder prüfe die Verbindung zu deiner KI.",
  ]
}

const isRefused = (err: unknown) =>
  /ConnectionRefused|ECONNREFUSED|Unable to connect/i.test(
    `${(err as { code?: string }).code ?? ""} ${(err as Error).message}`,
  )

const KEY_PATTERN =
  /\b(sk-[\w-]{16,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|glpat-[\w-]{16,}|xox[abprs]-[\w-]{10,}|AKIA[0-9A-Z]{16}|AIza[\w-]{30,})|-----BEGIN [A-Z ]*PRIVATE KEY-----|:\/\/[^\s:/@]+:[^\s/@]+@/

/** Obvious keys, tokens and URLs with a password: they must not reach the chat or the model. */
export const looksLikeKey = (text: string) => KEY_PATTERN.test(text)

/** Server-sent events from a fetch body: `{ event, data }` per frame (event defaults to "message"). */
export async function* sseFrames(body: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder()
  let buffer = ""
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true }).replaceAll("\r\n", "\n")
    let end = buffer.indexOf("\n\n")
    while (end >= 0) {
      const frame = parseFrame(buffer.slice(0, end))
      buffer = buffer.slice(end + 2)
      if (frame) yield frame
      end = buffer.indexOf("\n\n")
    }
  }
}

function parseFrame(raw: string) {
  let event = "message"
  const data: string[] = []
  for (const line of raw.split("\n")) {
    if (line.startsWith("event:")) event = line.slice(6).trim()
    else if (line.startsWith("data:")) data.push(line.slice(5).trimStart())
  }
  return data.length ? { event, data: data.join("\n") } : null
}
