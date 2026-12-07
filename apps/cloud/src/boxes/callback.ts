// POST /api/box/callback: a box reports `{ box_id, version, healthy, onboarding_complete,
// endpoint_id }` with its per-box bearer token, every 5 minutes and on change (cloud.md §6).

import { BoxReport } from "@workspace/box-cloud"
import { boxes, claimTokens } from "@workspace/cloud-db"
import { and, eq, isNull } from "drizzle-orm"
import type { Deps } from "../deps"
import { callbackTokenValid } from "./provision"
import { event, loadBox, transition } from "./state"

export type ReportResult = { status: 200 | 400 | 401 | 404 | 410; error?: string }

/** States in which a report means: first boot done, the box is ready. */
const FIRST_REPORT = ["booting", "converging"] as const

export async function handleReport(
  d: Deps,
  bearer: string | undefined,
  body: unknown,
): Promise<ReportResult> {
  const parsed = BoxReport.safeParse(body)
  if (!parsed.success) return { status: 400, error: "invalid report" }
  const r = parsed.data
  const secret = d.keys.callbackSecret
  if (!secret || !bearer || !callbackTokenValid(r.box_id, bearer, secret))
    return { status: 401, error: "invalid token" }

  return d.db.transaction(async (tx) => {
    const box = await loadBox(tx, r.box_id)
    if (!box) return { status: 404, error: "unknown box" } as const
    if (box.state === "deleted" || box.state === "destroying")
      return { status: 410, error: "box deleted" } as const
    const now = d.clock.now()
    await tx
      .update(boxes)
      .set({
        agentboxVersion: r.version,
        endpointId: r.endpoint_id,
        healthy: r.healthy,
        onboardingComplete: r.onboarding_complete,
        lastSeenAt: now,
      })
      .where(eq(boxes.id, box.id))
    // The box consumed its claim token on first boot; it can never be used again.
    await tx
      .update(claimTokens)
      .set({ usedAt: now })
      .where(and(eq(claimTokens.boxId, box.id), isNull(claimTokens.usedAt)))
    if (box.agentboxVersion && box.agentboxVersion !== r.version)
      await event(tx, d, box.id, "version", { message: `${box.agentboxVersion} → ${r.version}` })
    if (box.healthy !== null && box.healthy !== r.healthy)
      await event(tx, d, box.id, r.healthy ? "healthy" : "unhealthy")
    if (!box.onboardingComplete && r.onboarding_complete)
      await event(tx, d, box.id, "onboarding_complete")
    if ((FIRST_REPORT as readonly string[]).includes(box.state))
      await transition(tx, d, box, "ready", { set: { failures: 0, lastError: null } })
    return { status: 200 } as const
  })
}
