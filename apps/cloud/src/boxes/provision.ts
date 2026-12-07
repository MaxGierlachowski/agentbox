// Everything a new server needs: the image, a single-use claim token, the per-box callback token
// and the cloud-init user data (packages/box-cloud, cloud.md §6).
import { createHmac, timingSafeEqual } from "node:crypto"
import { issueClaimToken, renderUserData } from "@workspace/box-cloud"
import { claimTokens, customers, images, users } from "@workspace/cloud-db"
import { and, eq } from "drizzle-orm"
import type { Deps } from "../deps"
import { BOX_ROLE_LABEL, IMAGE_ROLE, RELEASE_LABEL } from "../provider/provider"
import { seconds } from "../runtime"
import type { BoxRow } from "./state"

export const PLAIN_IMAGE = "ubuntu-24.04"
export const CALLBACK_PATH = "/api/box/callback"

export const callbackToken = (boxId: string, secret: string) =>
  createHmac("sha256", secret).update(`agentbox-callback:${boxId}`).digest("base64url")

export function callbackTokenValid(boxId: string, token: string, secret: string) {
  const want = Buffer.from(callbackToken(boxId, secret))
  const got = Buffer.from(token)
  return got.length === want.length && timingSafeEqual(got, want)
}

/** The release snapshot for the box's location, else the plain image (and the installer runs). */
export async function pickImage(d: Deps, location: string) {
  if (d.config.release) {
    const [img] = await d.db
      .select()
      .from(images)
      .where(and(eq(images.release, d.config.release), eq(images.location, location)))
    if (img) return { image: img.snapshotId, installUrl: undefined }
    // Snapshots are baked by .github/workflows/box-image.yml and found by their labels.
    const found = await d.provider.findImage({
      [BOX_ROLE_LABEL]: IMAGE_ROLE,
      [RELEASE_LABEL]: d.config.release,
    })
    if (found) {
      const row = { id: d.ids.id("img"), release: d.config.release, location, snapshotId: found }
      await d.db
        .insert(images)
        .values({ ...row, createdAt: d.clock.now() })
        .onConflictDoNothing()
      return { image: found, installUrl: undefined }
    }
  }
  return { image: PLAIN_IMAGE, installUrl: d.config.installUrl }
}

export async function userDataFor(d: Deps, box: BoxRow, installUrl: string | undefined) {
  const { claim, edge, callbackSecret } = d.keys
  if (!claim || !edge || !callbackSecret) throw new Error("worker keys are not configured")
  const [owner] = await d.db
    .select({ id: users.id, email: users.email })
    .from(customers)
    .innerJoin(users, eq(users.id, customers.userId))
    .where(eq(customers.id, box.customerId))
  if (!owner) throw new Error(`box ${box.id} has no owner`)

  const now = d.clock.now()
  const jti = d.ids.secret()
  const claimToken = await issueClaimToken({
    boxId: box.id,
    userId: owner.id,
    email: owner.email,
    jti,
    privateKey: claim.privateKey,
    at: seconds(now),
  })
  await d.db.insert(claimTokens).values({
    jti,
    boxId: box.id,
    expiresAt: new Date(now.getTime() + 24 * 3600_000),
    createdAt: now,
  })
  return renderUserData({
    config: {
      cloud: { enabled: true, box_id: box.id, claim_public_keys: [claim.publicKey] },
      edge: { endpoint_id: edge.endpointId, public_keys: [edge.publicKey] },
      callback: { url: `${d.config.appUrl}${CALLBACK_PATH}` },
    },
    claimToken,
    callbackToken: callbackToken(box.id, callbackSecret),
    installUrl,
  })
}
