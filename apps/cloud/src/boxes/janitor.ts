// Every 10 minutes: provider inventory against the registry (cloud.md §4).
//  - a server with the box label but no live box row is deleted (orphan)
//  - a box row whose server is gone goes to failed (and the reconciler takes it from there)

import { boxes } from "@workspace/cloud-db"
import { inArray } from "drizzle-orm"
import type { Deps } from "../deps"
import { BOX_ID_LABEL } from "../provider/provider"
import { event, failBox } from "./state"

export const JANITOR_INTERVAL_MS = 10 * 60_000

/** States in which a box must have a server. */
const HAS_SERVER = ["booting", "converging", "ready", "stopped"] as const

export async function janitor(d: Deps) {
  const listedAt = d.clock.now()
  const servers = await d.provider.list(d.config.hcloud.labels)
  const ids = [...new Set(servers.map((s) => s.labels[BOX_ID_LABEL]).filter((x) => x != null))]
  const rows = ids.length
    ? await d.db
        .select({ id: boxes.id, state: boxes.state, serverId: boxes.serverId })
        .from(boxes)
        .where(inArray(boxes.id, ids))
    : []
  const live = new Map(rows.filter((r) => r.state !== "deleted").map((r) => [r.id, r]))

  let orphans = 0
  for (const s of servers) {
    const boxId = s.labels[BOX_ID_LABEL]
    const row = boxId ? live.get(boxId) : undefined
    // A row still provisioning may not have saved its server id yet; that server is not an orphan.
    const ours = row && (row.serverId === s.id || !row.serverId)
    if (ours) continue
    await d.provider.delete(s.id)
    orphans++
    d.log.warn("janitor.orphan_deleted", { server_id: s.id, box_id: boxId ?? null })
    if (boxId && rows.some((r) => r.id === boxId))
      await event(d.db, d, boxId, "orphan_deleted", { message: `server ${s.id}` })
  }

  const present = new Set(servers.map((s) => s.id))
  const expected = await d.db
    .select({ id: boxes.id, serverId: boxes.serverId, stateChangedAt: boxes.stateChangedAt })
    .from(boxes)
    .where(inArray(boxes.state, [...HAS_SERVER]))
  let vanished = 0
  for (const b of expected) {
    // Rows that changed after the listing may point at a server the listing could not see yet.
    if (!b.serverId || present.has(b.serverId) || b.stateChangedAt >= listedAt) continue
    vanished++
    await failBox(d, b.id, "the server disappeared")
  }
  d.log.info("janitor.done", { servers: servers.length, orphans, vanished })
}
