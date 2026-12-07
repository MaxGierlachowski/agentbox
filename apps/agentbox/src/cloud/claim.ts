// Hosted box, first boot: the claim token makes the cloud user the owner (ADR 0016).
import { type CloudConfig, verifyClaimToken } from "@workspace/box-cloud"
import type { SecretStore } from "@workspace/infra/secrets"
import type { Auth } from "../auth/auth"
import type { DeviceService } from "../devices/service"
import type { Kv } from "../kv"
import { log } from "../log"

/** Secret ref of the per-box bearer token for `[callback] url`. */
export const CALLBACK_TOKEN_REF = "cloud.callback_token"
const USED_JTIS = "cloud.claim.jtis"

export interface ClaimDeps {
  cloud: CloudConfig | null
  auth: Auth
  devices: DeviceService
  secrets: SecretStore
  kv: Kv
}

export interface ClaimInput {
  claimToken: string
  trustedDevice: string
  callbackToken?: string
}

/**
 * Verifies the claim token, records its `jti` (single use), creates the owner without a password,
 * trusts the edge device and stores the callback token. Re-running with a token of the same user
 * changes nothing but the edge device and the callback token.
 */
export async function cloudClaim(d: ClaimDeps, input: ClaimInput, at?: number) {
  const { cloud } = d
  if (!cloud) throw new Error("Not a cloud box: /etc/agentbox/cloud.toml does not enable it")
  if (input.trustedDevice !== cloud.edge.endpoint_id)
    throw new Error("--trusted-device differs from [edge] endpoint_id in cloud.toml")
  const claims = await verifyClaimToken(input.claimToken, {
    boxId: cloud.cloud.box_id,
    publicKeys: cloud.cloud.claim_public_keys,
    at,
  })
  const owner = d.auth.owner()
  const alreadyClaimed = owner !== null
  if (owner) {
    if (owner.authProvider !== "cloud" || owner.externalId !== claims.sub)
      throw new Error("This box already has another owner")
  } else {
    const used = d.kv.get<string[]>(USED_JTIS) ?? []
    if (used.includes(claims.jti)) throw new Error("This claim token was already used")
    d.kv.set(USED_JTIS, [...used, claims.jti])
    await d.auth.createOwner({
      name: claims.email.split("@")[0] || claims.email,
      email: claims.email,
      externalId: claims.sub,
    })
    log.info("box claimed through the cloud")
  }
  const ownerId = d.auth.owner()?.id
  if (!ownerId) throw new Error("owner missing after claim")
  await d.devices.trustEdge(input.trustedDevice, ownerId)
  if (input.callbackToken) await d.secrets.set(CALLBACK_TOKEN_REF, input.callbackToken, "token")
  return { email: claims.email.toLowerCase(), alreadyClaimed }
}
