import { type RunEvent, type RunStep, type RunSummary, stepsOf } from "@workspace/contract"
import type { Db } from "@workspace/infra/db"
import { schema } from "@workspace/infra/db"
import { and, asc, desc, eq, gte, inArray, lt, max } from "drizzle-orm"

type EventInput = RunEvent extends infer E
  ? E extends RunEvent
    ? Omit<E, "runId" | "seq" | "at">
    : never
  : never

const POLL_MS = 1000

export type StepLog = (data: string, stream?: "stdout" | "stderr" | "info") => void

export interface JobContext {
  signal: AbortSignal
  /** Writes to the step that started last. Steps that run at the same time use their own `log`. */
  log: StepLog
  step: <T>(name: string, fn: (log: StepLog) => Promise<T>) => Promise<T>
  check: (id: string, status: "ok" | "warn" | "fail", message: string) => void
}

/**
 * Persists run events and fans them out to live subscribers.
 *
 * SQLite is the source of truth, so a stream can resume from any `seq` after a reconnect.
 * In-process appends wake subscribers immediately; runs written by another process (the CLI
 * running the engine in-process) are picked up by polling.
 */
export class RunService {
  private readonly seqs = new Map<string, number>()
  private readonly waiters = new Map<string, Set<() => void>>()
  private secretValues: string[] = []
  private readonly extraValues = new Set<string>()
  /** Needles replaced in logs, longest first (whole values before their lines). */
  private needles: string[] = []
  private readonly active = new Map<string, AbortController>()

  constructor(
    private readonly db: Db,
    private readonly workspace = "default",
  ) {}

  /** Values that must never appear in logs (secret plaintexts); replaces the previous set. */
  setRedactions(values: Iterable<string>) {
    this.secretValues = [...values]
    this.rebuildNeedles()
  }

  /** Extra values to redact on top of the secret store (e.g. tokens seen in a PTY). */
  addRedaction(value: string) {
    this.extraValues.add(value)
    this.rebuildNeedles()
  }

  private rebuildNeedles() {
    const needles = new Set<string>()
    for (const value of [...this.secretValues, ...this.extraValues]) {
      if (value.length < 4) continue
      for (const v of [value, Buffer.from(value).toString("base64"), encodeURIComponent(value)])
        needles.add(v)
      // Multi-line secrets (SSH keys) are usually logged line by line: redact each line too.
      if (value.includes("\n"))
        for (const line of value.split(/\r?\n/).map((l) => l.trim()))
          if (line.length >= 8 && !/^-----(BEGIN|END) /.test(line)) needles.add(line)
    }
    this.needles = [...needles].sort((a, b) => b.length - a.length)
  }

  /**
   * Runs `job` in the background as a run with live events. `step` groups log lines under a
   * provider name in the UI; the run fails if the job throws.
   */
  start(title: string, actor: string, job: (ctx: JobContext) => Promise<void>): RunSummary {
    const run = this.create("apply", actor, title)
    const controller = new AbortController()
    this.active.set(run.id, controller)
    let current = "agentbox"
    // Errors a step already logged; anything else is logged when the job fails.
    const logged = new WeakSet<object>()
    const logTo = (provider: string, data: string, stream: "stdout" | "stderr" | "info" = "info") =>
      this.append(run.id, { type: "provider.log", provider, stream, data })
    const ctx: JobContext = {
      signal: controller.signal,
      log: (data, stream) => logTo(current, data, stream),
      step: async (name, fn) => {
        const started = Date.now()
        current = name
        this.append(run.id, { type: "provider.started", provider: name })
        try {
          const result = await fn((data, stream) => logTo(name, data, stream))
          this.append(run.id, {
            type: "provider.finished",
            provider: name,
            outcome: "ok",
            durationMs: Date.now() - started,
          })
          return result
        } catch (err) {
          this.append(run.id, {
            type: "provider.log",
            provider: name,
            stream: "stderr",
            data: `${errorMessage(err)}\n`,
          })
          if (err instanceof Object) logged.add(err)
          this.append(run.id, {
            type: "provider.finished",
            provider: name,
            outcome: controller.signal.aborted ? "cancelled" : "failed",
            durationMs: Date.now() - started,
          })
          throw err
        }
      },
      check: (id, status, message) =>
        this.append(run.id, { type: "check.result", provider: current, id, status, message }),
    }
    void job(ctx)
      .then(() => this.append(run.id, { type: "run.finished", status: "succeeded" }))
      .catch((err) => {
        if (!(err instanceof Object && logged.has(err)))
          this.append(run.id, {
            type: "provider.log",
            provider: "agentbox",
            stream: "stderr",
            data: `${errorMessage(err)}\n`,
          })
        this.append(run.id, {
          type: "run.finished",
          status: controller.signal.aborted ? "cancelled" : "failed",
        })
      })
      .finally(() => this.active.delete(run.id))
    return this.get(run.id)
  }

  /**
   * At startup: runs still pending or running belonged to a process that is gone (only the
   * server runs jobs). Marks them failed so the UI does not wait forever.
   */
  failInterrupted(reason = "Interrupted by a restart of agentbox") {
    const stale = this.db
      .select({ id: schema.runs.id })
      .from(schema.runs)
      .where(inArray(schema.runs.status, ["pending", "running"]))
      .all()
    for (const { id } of stale) {
      this.append(id, {
        type: "provider.log",
        provider: "agentbox",
        stream: "stderr",
        data: `${reason}\n`,
      })
      this.append(id, { type: "run.finished", status: "failed" })
    }
    return stale.length
  }

  /** Deletes finished runs (their events cascade) started before `before`. */
  prune(before: Date) {
    return this.db
      .delete(schema.runs)
      .where(
        and(
          lt(schema.runs.startedAt, before.toISOString()),
          inArray(schema.runs.status, ["succeeded", "failed", "cancelled"]),
        ),
      )
      .returning({ id: schema.runs.id })
      .all().length
  }

  cancel(id: string) {
    const controller = this.active.get(id)
    controller?.abort()
    return Boolean(controller)
  }

  /** Resolves when the run finished; returns its final status. */
  async wait(id: string) {
    for await (const event of this.stream(id, 0)) {
      if (event.type === "run.finished") return event.status
    }
    return this.get(id).status
  }

  /** Cancelled, but its job has not returned yet. */
  isStopping(id: string) {
    return this.active.get(id)?.signal.aborted ?? false
  }

  create(kind: RunSummary["kind"], actor: string, title = ""): RunSummary {
    const run = {
      id: crypto.randomUUID(),
      workspace: this.workspace,
      title,
      kind,
      status: "running" as const,
      actor,
      startedAt: new Date().toISOString(),
    }
    this.db.insert(schema.runs).values(run).run()
    this.seqs.set(run.id, 0)
    this.append(run.id, { type: "run.started", kind })
    return this.get(run.id)
  }

  append(runId: string, event: EventInput) {
    const seq = this.seqs.get(runId) ?? this.nextSeq(runId)
    this.seqs.set(runId, seq + 1)
    const full = this.redact({ ...event, runId, seq, at: new Date().toISOString() } as RunEvent)
    this.db
      .insert(schema.runEvents)
      .values({ runId, seq, type: full.type, payload: full, at: full.at })
      .run()
    if (full.type === "run.finished") {
      this.db
        .update(schema.runs)
        .set({ status: full.status, finishedAt: full.at })
        .where(eq(schema.runs.id, runId))
        .run()
      this.seqs.delete(runId)
    }
    for (const wake of this.waiters.get(runId) ?? []) wake()
  }

  get(id: string): RunSummary {
    const run = this.db.select().from(schema.runs).where(eq(schema.runs.id, id)).get()
    if (!run) throw new Error(`Run ${id} not found`)
    return toSummary(run)
  }

  /** How far its steps are. */
  steps(id: string): RunStep[] {
    const rows = this.db
      .select()
      .from(schema.runEvents)
      .where(
        and(
          eq(schema.runEvents.runId, id),
          inArray(schema.runEvents.type, ["provider.started", "provider.finished"]),
        ),
      )
      .orderBy(asc(schema.runEvents.seq))
      .all()
    return stepsOf(rows.map((row) => row.payload as RunEvent))
  }

  list(limit: number): RunSummary[] {
    return this.db
      .select()
      .from(schema.runs)
      .orderBy(desc(schema.runs.startedAt))
      .limit(limit)
      .all()
      .map(toSummary)
  }

  /** Yields events from `fromSeq` on, then follows live until the run finishes. */
  async *stream(runId: string, fromSeq: number, signal?: AbortSignal): AsyncGenerator<RunEvent> {
    let next = fromSeq
    while (!signal?.aborted) {
      // Register the waiter before reading, so an append between read and wait is not lost.
      const woke = this.waitFor(runId, signal)
      const rows = this.db
        .select()
        .from(schema.runEvents)
        .where(and(eq(schema.runEvents.runId, runId), gte(schema.runEvents.seq, next)))
        .orderBy(asc(schema.runEvents.seq))
        .all()
      for (const row of rows) {
        const event = row.payload as RunEvent
        next = event.seq + 1
        yield event
        if (event.type === "run.finished") {
          woke.cancel()
          return
        }
      }
      await woke.promise
    }
  }

  /** Next free seq for a run this process did not create (e.g. one interrupted by a restart). */
  private nextSeq(runId: string) {
    const row = this.db
      .select({ last: max(schema.runEvents.seq) })
      .from(schema.runEvents)
      .where(eq(schema.runEvents.runId, runId))
      .get()
    return (row?.last ?? -1) + 1
  }

  private waitFor(runId: string, signal?: AbortSignal) {
    let wake!: () => void
    const promise = new Promise<void>((resolve) => {
      wake = resolve
    })
    const set = this.waiters.get(runId) ?? new Set()
    this.waiters.set(runId, set)
    set.add(wake)
    const timer = setTimeout(wake, POLL_MS)
    const onAbort = () => wake()
    signal?.addEventListener("abort", onAbort, { once: true })
    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener("abort", onAbort)
      set.delete(wake)
      if (set.size === 0) this.waiters.delete(runId)
    }
    promise.then(cleanup)
    return { promise, cancel: () => wake() }
  }

  private redact(event: RunEvent): RunEvent {
    if (event.type === "provider.log") return { ...event, data: this.redactText(event.data) }
    if (event.type === "check.result")
      return {
        ...event,
        message: this.redactText(event.message),
        hint: event.hint && this.redactText(event.hint),
      }
    return event
  }

  /** Replaces every known secret in text with ***. */
  redactText(text: string) {
    for (const needle of this.needles) text = text.replaceAll(needle, "***")
    return text
  }
}

function errorMessage(err: unknown) {
  return err instanceof Error ? err.message : String(err)
}

/** Reads "Install 3 tools" back into data. Works for runs from before the data existed, too. */
export function describeTitle(title: string): Pick<RunSummary, "action" | "count"> {
  const [, verb, count] = /^(Install|Remove|Clone) (\d+) /.exec(title) ?? []
  if (!verb) return { action: null, count: null }
  return { action: verb.toLowerCase() as RunSummary["action"], count: Number(count) }
}

function toSummary(run: typeof schema.runs.$inferSelect): RunSummary {
  return {
    id: run.id,
    kind: run.kind,
    title: run.title,
    ...describeTitle(run.title),
    status: run.status,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    actor: run.actor,
  }
}
