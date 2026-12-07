// The worker role: takes due jobs from the queue, one at a time per worker.
import { BILLING_INTERVAL_MS, billingSweep, syncQuantity } from "./billing/service"
import { JANITOR_INTERVAL_MS, janitor } from "./boxes/janitor"
import { reconcileBox } from "./boxes/reconcile"
import { failBox } from "./boxes/state"
import { USAGE_INTERVAL_MS, usageGuard } from "./boxes/usage"
import { CLEANUP_INTERVAL_MS, cleanup } from "./cleanup"
import type { Deps } from "./deps"
import { claim, enqueue, finish, type Job, MAX_JOB_ATTEMPTS, resetAttempts, retry } from "./jobs"
import { errorMessage } from "./log"

async function run(d: Deps, job: Job): Promise<number | undefined> {
  switch (job.kind) {
    case "reconcile":
      if (!job.boxId) return
      return reconcileBox(d, job.boxId)
    case "janitor":
      await janitor(d)
      return JANITOR_INTERVAL_MS
    case "billing":
      await billingSweep(d)
      return BILLING_INTERVAL_MS
    case "usage":
      await usageGuard(d)
      return USAGE_INTERVAL_MS
    case "cleanup":
      await cleanup(d)
      return CLEANUP_INTERVAL_MS
    case "quantity":
      await syncQuantity(d, job.key.slice(job.key.indexOf(":") + 1))
      return
    default:
      d.log.warn("job.unknown_kind", { job_id: job.id, kind: job.kind })
  }
}

/** Runs one due job. False when nothing was due. */
export async function runOnce(d: Deps, worker: string) {
  const job = await claim(d.db, worker, d.clock.now())
  if (!job) return false
  try {
    const after = await run(d, job)
    await finish(d.db, job, d.clock.now(), after)
  } catch (err) {
    const error = errorMessage(err)
    const attempts = await retry(d.db, job, d.clock.now(), error)
    d.log.warn("job.failed", { job_id: job.id, kind: job.kind, box_id: job.boxId, attempts, error })
    if (attempts >= MAX_JOB_ATTEMPTS && job.boxId) {
      await failBox(d, job.boxId, error)
      await resetAttempts(d.db, job)
    }
  }
  return true
}

/** Runs due jobs until none is left (bounded, so a job that always reschedules at 0 stops). */
export async function drain(d: Deps, worker: string, max = 200) {
  let n = 0
  while (n < max && (await runOnce(d, worker))) n++
  return n
}

/** The periodic jobs: janitor, billing sweep, trial usage guard, cleanup. */
export const ensureJanitor = (d: Deps) =>
  d.db.transaction(async (tx) => {
    await enqueue(tx, d, { kind: "janitor", key: "janitor" })
    await enqueue(tx, d, { kind: "billing", key: "billing" })
    await enqueue(tx, d, { kind: "usage", key: "usage" })
    await enqueue(tx, d, { kind: "cleanup", key: "cleanup" })
  })

/** The loop of the worker role. Resolves once `signal` aborts and the current job is done. */
export async function workerLoop(d: Deps, worker: string, signal: AbortSignal, idleMs = 1_000) {
  await ensureJanitor(d)
  d.log.info("worker.started", { worker })
  while (!signal.aborted) {
    try {
      if (await runOnce(d, worker)) continue
    } catch (err) {
      d.log.error("worker.loop_error", { error: errorMessage(err) })
    }
    await Bun.sleep(idleMs)
  }
  d.log.info("worker.stopped", { worker })
}
