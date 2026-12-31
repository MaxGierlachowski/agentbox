import {
  MESSAGE_REFUSALS,
  type MessageResult,
  PEER_LIMITS,
  PEER_VERSION,
  type PeerHello,
  type PeerMessage,
} from "@workspace/contract"
import type { Db } from "@workspace/infra/db"
import { schema } from "@workspace/infra/db"
import { and, asc, eq, isNull } from "drizzle-orm"
import { z } from "zod"
import { log } from "../log"
import type { Peer, PeerBook } from "./book"
import type { Answer, Dial, Line } from "./line"

const { peerOutbox } = schema

const SECOND = 1000
const MINUTE = 60 * SECOND
/**
 * Between two tries, the last one again and again. A box that is back says hello, and what waits goes at once. These
 * count when that hello gets lost: then it is under a minute, with the 10 s a try may take.
 */
const WAITS = [5 * SECOND, 15 * SECOND, 30 * SECOND]
const IDLE_MS = 10 * MINUTE
/** Of one request, so that a slow line gets it through. */
const BATCH_CHARS = 512 * 1024

const Results = z.object({
  results: z.array(
    z.union([
      z.object({ id: z.string(), result: z.enum(["ok", "known"]) }),
      z.object({ id: z.string(), result: z.literal("refused"), reason: z.enum(MESSAGE_REFUSALS) }),
    ]),
  ),
})
/** Results of the messages that were asked about; what another server says beyond that does not count. */
export function readResults(body: unknown, asked: PeerMessage[]): MessageResult[] {
  const ids = new Set(asked.map((m) => m.id))
  return Results.safeParse(body).data?.results.filter(({ id }) => ids.has(id)) ?? []
}

interface Trip {
  running: Promise<void> | null
  again: boolean
  tries: number
  timer?: ReturnType<typeof setTimeout>
}

export interface CourierDeps {
  db: Db
  book: PeerBook
  dial: Dial
  /** The keys of an ended connection are gone. */
  onForgotten: () => Promise<void>
  /** How this box describes itself to that one. */
  self: (row: Peer) => Promise<PeerHello>
  /** The other box says that it is over. */
  onEnded: (id: string) => Promise<void>
  /** Something for agentbox-ui is in the outbox. */
  onResults: () => void
}

/** Brings what waits to the other boxes: one thing after the other for each, again until it is there. */
export class Courier {
  private readonly trips = new Map<string, Trip>()
  private readonly lines = new Map<
    string,
    { line: Promise<Line>; idle: ReturnType<typeof setTimeout> }
  >()
  private isStopped = false

  constructor(private readonly d: CourierDeps) {}

  /** They asked something after the end and were told. */
  private readonly knowEnd = new Set<string>()

  /** What the other box last heard about us. */
  readonly told = new Map<string, string>()

  private trip(id: string) {
    const trip = this.trips.get(id) ?? { running: null, again: false, tries: 0 }
    this.trips.set(id, trip)
    return trip
  }

  /** Tries at once. Resolves after this try. */
  go(id: string): Promise<void> {
    const trip = this.trip(id)
    clearTimeout(trip.timer)
    trip.timer = undefined
    trip.again = true
    trip.running ??= this.run(id, trip)
    return trip.running
  }

  /** Starts for whatever waits and is not on its way, for example after a restart. */
  goAll() {
    for (const row of this.d.book.all()) {
      const { running, timer } = this.trip(row.id)
      if (!running && !timer && this.waits(row)) void this.go(row.id)
    }
  }

  /** The other box is there: what waited for it goes now. */
  heard(row: Peer) {
    this.d.book.noteReach(row.id, { online: true, outdated: false })
    this.d.book.set(row.id, { seenAt: new Date() })
    const trip = this.trip(row.id)
    trip.tries = 0
    if (trip.timer && this.waits(row)) void this.go(row.id)
  }

  /** It just heard from our answer that it is over. If that answer was lost, this tells it again. */
  heardOfEnd(id: string) {
    this.knowEnd.add(id)
    void this.go(id)
  }

  private unsent(id: string) {
    return this.d.db
      .select()
      .from(peerOutbox)
      .where(and(eq(peerOutbox.peer, id), isNull(peerOutbox.result)))
      .orderBy(asc(peerOutbox.seq))
      .limit(PEER_LIMITS.messages)
      .all()
  }

  private waits(row: Peer) {
    return row.tell !== null || (row.state === "active" && this.unsent(row.id).length > 0)
  }

  private async run(id: string, trip: Trip) {
    // Never ends before `go` has kept the promise.
    await null
    try {
      while (trip.again && !this.isStopped) {
        trip.again = false
        let row = this.d.book.get(id)
        while (row && this.waits(row) && !this.isStopped) {
          const isDone = await this.step(row).catch((err) => {
            log.warn({ peer: id, err: (err as Error).name }, "could not write to another box")
            return false
          })
          if (!isDone) {
            const wait = WAITS[Math.min(trip.tries++, WAITS.length - 1)]
            trip.timer = setTimeout(() => void this.go(id), wait)
            trip.timer.unref?.()
            break
          }
          trip.tries = 0
          row = this.d.book.get(id)
        }
      }
    } finally {
      trip.running = null
    }
  }

  /** The next thing for this box. False: later again. */
  private async step(row: Peer) {
    const { book } = this.d
    const plain = { v: PEER_VERSION }
    if (row.tell === "end") {
      const answer = await this.post(row, "end", plain)
      // Whoever was told already does not let us in any more.
      const isOver = answer ? [200, 404, 410].includes(answer.status) : this.knowEnd.has(row.id)
      if (!isOver) return false
      this.knowEnd.delete(row.id)
      await book.forget(row)
      this.hangUp(row.id)
      await this.d.onForgotten()
      return true
    }
    if (row.tell === "ready") {
      if ((await this.post(row, "ready", plain))?.status !== 200) return false
      if (book.get(row.id)?.tell === "ready") book.set(row.id, { tell: null })
      return true
    }
    if (row.tell === "hello") {
      const self = await this.d.self(row)
      if ((await this.post(row, "hello", self))?.status !== 200) return false
      this.told.set(row.id, JSON.stringify(self))
      if (book.get(row.id)?.tell === "hello") book.set(row.id, { tell: null })
      return true
    }
    return this.deliver(row)
  }

  private async deliver(row: Peer) {
    let size = 0
    const batch = this.unsent(row.id).filter(({ body }, i) => {
      size += JSON.stringify(body).length
      return i === 0 || size <= BATCH_CHARS
    })
    const messages = batch.map(({ body }) => body as unknown as PeerMessage)
    const answer = await this.post(row, "messages", { v: PEER_VERSION, messages })
    if (answer?.status !== 200) return false
    const results = readResults(answer.body, messages)
    for (const result of results)
      this.d.db
        .update(peerOutbox)
        .set({ result })
        .where(and(eq(peerOutbox.peer, row.id), eq(peerOutbox.id, result.id)))
        .run()
    if (results.length) this.d.onResults()
    return new Set(results.map(({ id }) => id)).size === messages.length
  }

  /** Null when nothing came back. Notes what the answer says about the other box. */
  private async post(row: Peer, path: string, body: unknown): Promise<Answer | null> {
    const { book } = this.d
    let answer: Answer
    try {
      answer = await (await this.line(row)).post(`/api/peer/${path}`, body)
    } catch {
      // The next try starts with a new connection.
      this.hangUp(row.id)
      book.noteReach(row.id, { online: false })
      return null
    }
    const { status } = answer
    const reason = (answer.body as { reason?: unknown } | null)?.reason
    const isOutdated = status === 404 || reason === "outdated"
    // Its gateway answers for it while the box itself is down.
    book.noteReach(row.id, { online: status < 500, outdated: isOutdated })
    if (status === 200) book.set(row.id, { seenAt: new Date() })
    if (status === 410 && row.tell !== "end") await this.d.onEnded(row.id)
    return answer
  }

  private line(row: Peer): Promise<Line> {
    const open = this.lines.get(row.id)
    if (open) {
      open.idle.refresh()
      return open.line
    }
    const target = this.d.book.target(row)
    if (!target) return Promise.reject(new Error("No address or key"))
    const line = this.d.dial(target)
    const idle = setTimeout(() => this.hangUp(row.id), IDLE_MS)
    idle.unref?.()
    this.lines.set(row.id, { line, idle })
    return line
  }

  /** Its address has changed, or it is over. */
  hangUp(id: string) {
    const open = this.lines.get(id)
    if (!open) return
    this.lines.delete(id)
    clearTimeout(open.idle)
    open.line.then((line) => line.close()).catch(() => {})
  }

  stop() {
    this.isStopped = true
    for (const { timer } of this.trips.values()) clearTimeout(timer)
    for (const id of [...this.lines.keys()]) this.hangUp(id)
  }
}
