import { randomUUID } from "node:crypto"
import type { GuideItem, GuideState, OnboardingStep } from "@workspace/contract"
import type { Kv } from "../kv"
import { log } from "../log"
import prompt from "./prompt.md" with { type: "text" }

const KEY = "guide"
const KICKOFF =
  "[Setup screen] The owner connected their AI and opened the setup chat. Greet them in one sentence and start."

interface Stored {
  sessionId: string
  items: GuideItem[]
}

export interface GuideDeps {
  kv: Kv
  /** Hermes' API server key (from its .env); null while Hermes is not set up. */
  apiKey: () => string | null
  baseUrl?: string
  fetch?: typeof fetch
  /** Removes secrets from text shown to the owner. */
  redact?: (text: string) => string
}

/** The setup guide: a chat with Hermes through its OpenAI compatible API server (streamed). */
export class GuideService {
  private state: Stored
  private busy = false
  private queue: string[] = []
  /** Approval item id → Hermes run id, for answering it. */
  private runs = new Map<string, string>()

  constructor(private readonly deps: GuideDeps) {
    const saved = deps.kv.get<Stored>(KEY)
    this.state = saved ?? { sessionId: newSession(), items: [] }
    // A restart ended any turn that was running.
    for (const item of this.state.items) if (item.kind === "tool") item.status = "done"
  }

  get(): GuideState {
    const redact = this.deps.redact ?? ((t: string) => t)
    const items = this.state.items.map((i) =>
      "text" in i ? { ...i, text: redact(i.text) } : i,
    ) as GuideItem[]
    return { items, busy: this.busy }
  }

  start(): GuideState {
    if (!this.state.items.length && !this.busy) void this.turn(KICKOFF)
    return this.get()
  }

  send(text: string, note = false): GuideState {
    this.push({ id: randomUUID(), kind: note ? "note" : "user", text })
    const message = note ? `[Setup screen] ${text}` : text
    if (this.busy) this.queue.push(message)
    else void this.turn(message)
    return this.get()
  }

  show(step: OnboardingStep) {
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
    return this.send(note, true)
  }

  async approve(id: string, choice: string): Promise<GuideState> {
    const item = this.state.items.find((i) => i.id === id)
    const runId = this.runs.get(id)
    if (item?.kind !== "approval" || item.answer) throw new Error("Nothing to answer")
    if (!item.choices.includes(choice)) throw new Error(`Choose one of: ${item.choices.join(", ")}`)
    if (!runId) throw new Error("This request has expired")
    const res = await this.request(`/v1/runs/${encodeURIComponent(runId)}/approval`, { choice })
    if (!res.ok) throw new Error(`Hermes did not take the answer (HTTP ${res.status})`)
    item.answer = choice
    this.save()
    return this.get()
  }

  reset(): GuideState {
    if (this.busy) throw new Error("Wait until Hermes has answered")
    this.state = { sessionId: newSession(), items: [] }
    this.queue = []
    this.save()
    return this.get()
  }

  private push(item: GuideItem) {
    this.state.items.push(item)
    this.save()
  }

  private save() {
    this.deps.kv.set(KEY, this.state)
  }

  private request(path: string, body: unknown, headers: Record<string, string> = {}) {
    const key = this.deps.apiKey()
    if (!key) throw new Error("Hermes is not set up yet")
    return (this.deps.fetch ?? fetch)(`${this.deps.baseUrl ?? "http://127.0.0.1:8642"}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}`, ...headers },
      body: JSON.stringify(body),
    })
  }

  /** One turn: streams Hermes' answer into the transcript, then sends what was queued meanwhile. */
  private async turn(message: string) {
    this.busy = true
    try {
      const res = await this.request(
        "/v1/chat/completions",
        {
          stream: true,
          messages: [
            { role: "system", content: prompt },
            { role: "user", content: message },
          ],
        },
        { "X-Hermes-Session-Id": this.state.sessionId },
      )
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
      for await (const frame of sseFrames(res.body)) this.apply(frame)
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      log.warn({ err: reason.slice(0, 200) }, "setup guide turn failed")
      this.push({
        id: randomUUID(),
        kind: "error",
        text: "Hermes did not answer. Check Connect AI, then send your message again.",
      })
    } finally {
      for (const item of this.state.items) if (item.kind === "tool") item.status = "done"
      this.busy = false
      this.save()
    }
    const next = this.queue.splice(0).join("\n\n")
    if (next) await this.turn(next)
  }

  private apply({ event, data }: { event: string; data: string }) {
    if (data === "[DONE]") return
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
    const choice = (json.choices as { delta?: { content?: string } }[] | undefined)?.[0]
    const error = (json.error as { message?: string } | undefined)?.message
    if (error) this.push({ id: randomUUID(), kind: "error", text: error })
    const text = choice?.delta?.content
    if (!text) return
    const last = this.state.items.at(-1)
    if (last?.kind === "assistant") last.text += text
    else this.state.items.push({ id: randomUUID(), kind: "assistant", text })
  }

  private toolProgress(json: Record<string, unknown>) {
    const id = String(json.toolCallId ?? "")
    const existing = this.state.items.find((i) => i.kind === "tool" && i.id === id)
    if (json.status === "completed") {
      if (existing?.kind === "tool") existing.status = "done"
      return this.save()
    }
    const label = String(json.label ?? json.tool ?? "")
    // Opening a setup screen shows the screen itself; no need for a line about it.
    if (!existing && !label.includes("guide.show"))
      this.push({ id, kind: "tool", label, status: "running" })
  }
}

const newSession = () => `agentbox-setup-${randomUUID()}`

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
