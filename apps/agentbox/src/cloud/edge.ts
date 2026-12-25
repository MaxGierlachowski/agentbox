import { errors, importJWK, jwtVerify } from "jose"
import type { CloudConfig } from "./config"

export const EDGE_IDENTITY_HEADER = "x-agentbox-edge-identity"

const ALG = "EdDSA"
const TYP = "edge-identity"
/** The edge signs a fresh token for every request (ADR 0016). */
const MAX_LIFETIME_S = 60
const CLOCK_TOLERANCE_S = 30

/**
 * Verifies the token the edge adds to every forwarded request against the pinned edge key.
 * Returns the owner's control-plane user id, and the team member's when one of them is asking.
 * Null when the token is missing or invalid.
 */
export async function verifyEdgeIdentity(
  token: string | null,
  cloud: Pick<CloudConfig, "boxId" | "edge">,
  now = new Date(),
): Promise<{ sub: string; member: string | null; memberName: string | null } | null> {
  if (!token || !cloud.edge.publicKey) return null
  try {
    const key = await importJWK({ kty: "OKP", crv: "Ed25519", x: cloud.edge.publicKey }, ALG)
    const { payload } = await jwtVerify(token, key, {
      algorithms: [ALG],
      typ: TYP,
      audience: cloud.boxId,
      requiredClaims: ["exp", "iat", "sub"],
      maxTokenAge: MAX_LIFETIME_S,
      clockTolerance: CLOCK_TOLERANCE_S,
      currentDate: now,
    })
    if (!payload.sub) return null
    const text = (claim: unknown) => (typeof claim === "string" ? claim : null)
    return {
      sub: payload.sub,
      member: text(payload.member),
      memberName: text(payload.memberName),
    }
  } catch (err) {
    if (err instanceof errors.JOSEError) return null
    throw err
  }
}
