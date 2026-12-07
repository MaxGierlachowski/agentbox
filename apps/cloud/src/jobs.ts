// The job queue: rows in `jobs`, claimed with FOR UPDATE SKIP LOCKED so any number of workers can
// run. One row per key; enqueueing an existing key bumps its generation, and a job that finishes
// while its generation moved on runs again instead of being marked done.

import { type Db, jobs, type Tx } from "@workspace/cloud-db"
import { and, asc, eq, isNull, lt, lte, or, sql } from "drizzle-orm"
import type { Clock, Ids } from "./runtime"

export type Job = typeof jobs.$inferSelect
export type JobKind = "reconcile" | "janitor" | "billing" | "quantity" | "cleanup" | "usage"

export const MAX_JOB_ATTEMPTS = 5
/** A worker that dies holding a job releases it after this. */
const LEASE_MS = 5 * 60_000

export const reconcileKey = (boxId: string) => `reconcile:${boxId}`
/** Brings the subscription quantity in step with the customer's boxes. */
export const quantityKey = (customerId: string) => `quantity:${customerId}`
export const backoffMs = (attempts: number) => Math.min(5_000 * 2 ** (attempts - 1), 5 * 60_000)

const ts = (d: Date) => sql`${d.toISOString()}::timestamptz`

export async function enqueue(
  tx: Tx,
  d: { clock: Clock; ids: Ids },
  job: { kind: JobKind; key: string; boxId?: string; runAt?: Date },
) {
  const now = d.clock.now()
  const runAt = job.runAt ?? now
  await tx
    .insert(jobs)
    .values({
      id: d.ids.id("job"),
      key: job.key,
      kind: job.kind,
      boxId: job.boxId,
      runAt,
      createdAt: now,
    })
    .onConflictDoUpdate({
      target: jobs.key,
      set: {
        runAt: sql`case when ${jobs.doneAt} is null then least(${jobs.runAt}, ${ts(runAt)}) else ${ts(runAt)} end`,
        generation: sql`${jobs.generation} + 1`,
        doneAt: null,
      },
    })
}

/** Takes the most overdue job and leases it to `worker`. */
export async function claim(db: Db, worker: string, now: Date): Promise<Job | null> {
  return db.transaction(async (tx) => {
    const [job] = await tx
      .select()
      .from(jobs)
      .where(
        and(
          isNull(jobs.doneAt),
          lte(jobs.runAt, now),
          or(isNull(jobs.lockedUntil), lt(jobs.lockedUntil, now)),
        ),
      )
      .orderBy(asc(jobs.runAt))
      .limit(1)
      .for("update", { skipLocked: true })
    if (!job) return null
    const lockedUntil = new Date(now.getTime() + LEASE_MS)
    await tx.update(jobs).set({ lockedBy: worker, lockedUntil }).where(eq(jobs.id, job.id))
    return { ...job, lockedBy: worker, lockedUntil }
  })
}

/** Success: done, or again in `afterMs`. Runs again at once if it was enqueued meanwhile. */
export async function finish(db: Db, job: Job, now: Date, afterMs?: number) {
  const same = sql`${jobs.generation} = ${job.generation}`
  const next = new Date(now.getTime() + (afterMs ?? 0))
  await db
    .update(jobs)
    .set({
      doneAt: afterMs === undefined ? sql`case when ${same} then ${ts(now)} else null end` : null,
      runAt: sql`case when ${same} then ${ts(next)} else ${ts(now)} end`,
      attempts: 0,
      lastError: null,
      lockedBy: null,
      lockedUntil: null,
    })
    .where(eq(jobs.id, job.id))
}

/** Failure: retried with exponential backoff. Returns the attempts so far. */
export async function retry(db: Db, job: Job, now: Date, error: string) {
  const attempts = job.attempts + 1
  await db
    .update(jobs)
    .set({
      attempts,
      lastError: error.slice(0, 2000),
      runAt: new Date(now.getTime() + backoffMs(attempts)),
      lockedBy: null,
      lockedUntil: null,
    })
    .where(eq(jobs.id, job.id))
  return attempts
}

export async function resetAttempts(db: Db, job: Job) {
  await db.update(jobs).set({ attempts: 0 }).where(eq(jobs.id, job.id))
}
