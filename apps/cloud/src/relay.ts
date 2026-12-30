import type { BoxCallback } from "@workspace/cloud-contract"
import { boxes, relayEndpoints } from "@workspace/cloud-db"
import { and, eq, gt, isNull, notInArray, or } from "drizzle-orm"
import type { Ctx } from "./ctx"

/** A box opens its pairing window for 10 minutes; a wrong clock there must not keep it open longer. */
const PAIRING_MAX_MS = 10 * 60_000

/** Takes over from a box's report who else may use the relay. Older boxes do not say. */
export async function saveRelayAccess(
  ctx: Ctx,
  boxId: string,
  { devices, pairing_until }: Pick<BoxCallback, "devices" | "pairing_until">,
) {
  if (!devices) return
  const saved = await ctx.db
    .select({ endpointId: relayEndpoints.endpointId })
    .from(relayEndpoints)
    .where(eq(relayEndpoints.boxId, boxId))
  const before = new Set(saved.map((row) => row.endpointId))
  const now = new Set(devices)
  // One by one: D1 allows 100 parameters a statement, and usually nothing changed.
  for (const endpointId of now)
    if (!before.has(endpointId))
      await ctx.db.insert(relayEndpoints).values({ endpointId, boxId }).onConflictDoNothing()
  for (const endpointId of before)
    if (!now.has(endpointId))
      await ctx.db
        .delete(relayEndpoints)
        .where(and(eq(relayEndpoints.boxId, boxId), eq(relayEndpoints.endpointId, endpointId)))
  const until = pairing_until
    ? Math.min(Date.parse(pairing_until), ctx.now() + PAIRING_MAX_MS)
    : null
  await ctx.db.update(boxes).set({ pairingUntil: until }).where(eq(boxes.id, boxId))
}

/**
 * Whether the relay lets this endpoint in; null: no. `known` is false for a guest: while somebody
 * pairs a device, its endpoint id is still unknown.
 */
export async function relayAccess(ctx: Ctx, endpointId: string) {
  if (!/^[0-9a-f]{64}$/.test(endpointId)) return null
  const live = and(isNull(boxes.deletedAt), notInArray(boxes.state, ["deleted", "destroying"]))
  const [known] = await ctx.db
    .select({ id: boxes.id })
    .from(boxes)
    .leftJoin(relayEndpoints, eq(relayEndpoints.boxId, boxes.id))
    .where(
      and(live, or(eq(boxes.endpointId, endpointId), eq(relayEndpoints.endpointId, endpointId))),
    )
    .limit(1)
  if (known) return { known: true }
  const [pairing] = await ctx.db
    .select({ id: boxes.id })
    .from(boxes)
    .where(and(live, gt(boxes.pairingUntil, ctx.now())))
    .limit(1)
  return pairing ? { known: false } : null
}
