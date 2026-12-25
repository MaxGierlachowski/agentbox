import { boxes } from "@workspace/cloud-db"
import { eq } from "drizzle-orm"
import { cancelSubscriptions, closeCheckout } from "../billing/service"
import type { Ctx } from "../ctx"
import { cancelOpenJob, UserError } from "./service"
import type { BoxRow } from "./state"

/** Ends billing first (a failure there keeps the box), then lets the reconciler destroy the box. */
export async function releaseBox(ctx: Ctx, box: BoxRow) {
  await closeCheckout(ctx, box, { refund: true })
  await cancelSubscriptions(ctx, { boxId: box.id })
  await ctx.db
    .update(boxes)
    .set({ desiredState: "deleted", updatedAt: ctx.now() })
    .where(eq(boxes.id, box.id))
  await cancelOpenJob(ctx, box.id)
  await ctx.boxEvent(box.id, "delete", "deletion requested")
}

export async function deleteBox(ctx: Ctx, box: BoxRow, confirmName: string) {
  if (confirmName !== box.name) throw new UserError("BAD_REQUEST", "Type the box name to confirm.")
  await releaseBox(ctx, box)
}
