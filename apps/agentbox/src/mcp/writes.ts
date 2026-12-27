import { createHash } from "node:crypto"
import type { Target, WriteRequest } from "@workspace/contract"

/** How long a call waits for the owner. Longer, and the program that asks gives up. */
const HOLD_MS = 45_000
/** How long a question stays open, and a yes counts for a caller that comes back. */
const OPEN_MS = 30 * 60_000

interface Entry extends WriteRequest {
  key: string
  answer: "yes" | "no" | null
  wake: Set<() => void>
}

export interface Call {
  id: string
  name: string
  target: Target
  tool: string
  args: unknown
}

/**
 * Asks the owner before a connector writes. A yes counts for one call with exactly these values, so
 * nobody can swap the recipient afterwards.
 */
export class WriteGate {
  private entries: Entry[] = []

  constructor(
    private readonly d: {
      /** Tells the owner about a new question. */
      notify: (request: WriteRequest) => void
      holdMs?: number
      now?: () => number
    },
  ) {}

  private get now() {
    return (this.d.now ?? Date.now)()
  }

  private open() {
    this.entries = this.entries.filter((e) => Date.parse(e.askedAt) > this.now - OPEN_MS)
    return this.entries
  }

  /** What still waits for the owner, oldest first. */
  list(): WriteRequest[] {
    return this.open()
      .filter((e) => !e.answer)
      .map(({ key: _, answer: _a, wake: _w, ...request }) => request)
  }

  answer(id: string, allow: boolean) {
    const entry = this.open().find((e) => e.id === id && !e.answer)
    if (!entry) throw new Error("This question is over.")
    entry.answer = allow ? "yes" : "no"
    for (const wake of entry.wake) wake()
    return { ok: true }
  }

  /** `waiting`: the owner has not answered yet, the same call may come again. */
  async ask(call: Call, signal?: AbortSignal): Promise<"yes" | "no" | "waiting"> {
    const { id, name, target, tool, args } = call
    const values = JSON.stringify(sorted(args))
    const key = createHash("sha256").update([id, target, tool, values].join("\n")).digest("hex")
    let entry = this.open().find((e) => e.key === key)
    if (!entry) {
      const askedAt = new Date(this.now).toISOString()
      const request = { id: crypto.randomUUID(), connector: id, name, target, tool, args, askedAt }
      entry = { ...request, key, answer: null, wake: new Set() }
      this.entries.push(entry)
      this.d.notify(request)
    }
    if (!entry.answer) await this.wait(entry, signal)
    // Two callers may wait for the same yes: it counts once.
    if (signal?.aborted || !entry.answer || !this.entries.includes(entry)) return "waiting"
    this.entries = this.entries.filter((e) => e !== entry)
    return entry.answer
  }

  private wait(entry: Entry, signal?: AbortSignal) {
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer)
        entry.wake.delete(done)
        signal?.removeEventListener("abort", done)
        resolve()
      }
      const timer = setTimeout(done, this.d.holdMs ?? HOLD_MS)
      entry.wake.add(done)
      signal?.addEventListener("abort", done)
    })
  }
}

/** The same values in another order are the same call. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted)
  if (typeof value !== "object" || value === null) return value
  const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))
  return Object.fromEntries(entries.map(([k, v]) => [k, sorted(v)]))
}
