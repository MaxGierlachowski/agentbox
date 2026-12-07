// Every 15 minutes during the trial (cloud.md §7): a trial box that ran its CPU flat out or sent
// a lot of traffic for the last hour is stopped, and operators get an alarm (trial.auto_stopped).
// The customer may start it again; the next check stops it again while the load stays.

import { boxes, customers } from "@workspace/cloud-db"
import { eq } from "drizzle-orm"
import type { Deps } from "../deps"
import { enqueue, reconcileKey } from "../jobs"
import { errorMessage } from "../log"
import { subscriptionOf } from "./service"
import { event } from "./state"

export const USAGE_INTERVAL_MS = 15 * 60_000
const WINDOW_SECONDS = 3600

export async function usageGuard(d: Deps) {
  const { cpu, egressBytesPerSecond } = d.config.trialLimits
  const running = await d.db
    .select({ id: boxes.id, serverId: boxes.serverId, customerId: boxes.customerId })
    .from(boxes)
    .innerJoin(customers, eq(customers.id, boxes.customerId))
    .where(eq(boxes.state, "ready"))
  for (const box of running) {
    if (!box.serverId) continue
    if ((await subscriptionOf(d, box.customerId))?.status !== "trialing") continue
    const usage = await d.provider.usage(box.serverId, WINDOW_SECONDS).catch((err) => {
      d.log.warn("usage.unavailable", { box_id: box.id, error: errorMessage(err) })
      return null
    })
    if (!usage) continue
    const over = usage.cpu >= cpu || usage.egressBytesPerSecond >= egressBytesPerSecond
    if (!over) continue
    const message = `cpu ${Math.round(usage.cpu)}, egress ${Math.round(usage.egressBytesPerSecond / 1e6)} MB/s over the last hour`
    await d.db.transaction(async (tx) => {
      await tx.update(boxes).set({ desiredState: "stopped" }).where(eq(boxes.id, box.id))
      await event(tx, d, box.id, "trial_auto_stopped", { message })
      await enqueue(tx, d, { kind: "reconcile", key: reconcileKey(box.id), boxId: box.id })
    })
    d.log.warn("trial.auto_stopped", {
      box_id: box.id,
      customer_id: box.customerId,
      cpu: usage.cpu,
      egress_bytes_per_second: usage.egressBytesPerSecond,
    })
  }
}
