// Box states and their transitions (docs/plan/cloud.md §4). Every change is a compare-and-set on
// the current state plus a box_events row, so the api (callback) and the worker cannot race.

import { type BoxState, boxEvents, boxes, type Tx } from "@workspace/cloud-db"
import { and, eq } from "drizzle-orm"
import type { Deps } from "../deps"
import { enqueue, reconcileKey } from "../jobs"

export type BoxRow = typeof boxes.$inferSelect

/** Retries after the first failed provisioning; then the server is destroyed and the box stays failed. */
export const MAX_RETRIES = 3

const NEXT: Record<BoxState, BoxState[]> = {
  requested: ["provisioning", "failed", "destroying"],
  provisioning: ["booting", "failed", "destroying"],
  booting: ["converging", "ready", "failed", "destroying"],
  converging: ["ready", "failed", "destroying"],
  ready: ["stopped", "failed", "destroying"],
  stopped: ["ready", "failed", "destroying"],
  failed: ["requested", "destroying"],
  destroying: ["deleted"],
  deleted: [],
}

export const canMove = (from: BoxState, to: BoxState) => NEXT[from].includes(to)

type ClockLog = Pick<Deps, "clock" | "log">

/** Moves `box` to `to` if it is still in `box.state`. Returns false when someone else moved it. */
export async function transition(
  tx: Tx,
  d: ClockLog,
  box: Pick<BoxRow, "id" | "state">,
  to: BoxState,
  o: { set?: Partial<BoxRow>; message?: string } = {},
) {
  if (!canMove(box.state, to)) throw new Error(`box ${box.id}: ${box.state} → ${to} is not allowed`)
  const now = d.clock.now()
  const moved = await tx
    .update(boxes)
    .set({ ...o.set, state: to, stateChangedAt: now })
    .where(and(eq(boxes.id, box.id), eq(boxes.state, box.state)))
    .returning({ id: boxes.id })
  if (!moved.length) return false
  await event(tx, d, box.id, "state", { from: box.state, to, message: o.message })
  d.log.info("box.state", { box_id: box.id, from: box.state, to })
  return true
}

export async function event(
  tx: Tx,
  d: Pick<Deps, "clock">,
  boxId: string,
  kind: string,
  e: { from?: BoxState; to?: BoxState; message?: string } = {},
) {
  await tx.insert(boxEvents).values({
    boxId,
    at: d.clock.now(),
    kind,
    fromState: e.from,
    toState: e.to,
    message: e.message,
  })
}

export async function loadBox(tx: Tx, id: string) {
  const [box] = await tx.select().from(boxes).where(eq(boxes.id, id))
  return box ?? null
}

/** Marks a box failed; the reconciler then destroys its server and retries or gives up. */
export async function failBox(d: Deps, boxId: string, reason: string) {
  await d.db.transaction(async (tx) => {
    const box = await loadBox(tx, boxId)
    if (!box || box.desiredState === "deleted" || !canMove(box.state, "failed")) return
    const failures = box.failures + 1
    const moved = await transition(tx, d, box, "failed", {
      set: { failures, lastError: reason },
      message: reason,
    })
    if (!moved) return
    d.log.error("box.failed", { box_id: boxId, from: box.state, failures, error: reason })
    if (failures > MAX_RETRIES) {
      await event(tx, d, boxId, "gave_up", { message: `failed ${failures} times` })
      d.log.error("box.gave_up", { box_id: boxId, failures })
    }
    await enqueue(tx, d, { kind: "reconcile", key: reconcileKey(boxId), boxId })
  })
}
