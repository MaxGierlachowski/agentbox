import { errors, importJWK, jwtVerify } from "jose"
import type { CloudConfig } from "./config"

export const EDGE_IDENTITY_HEADER = "x-agentbox-edge-identity"

const ALG = "EdDSA"
const TYP = "edge-identity"
/** The edge signs a fresh token for every request (ADR 0016). */
const MAX_LIFETIME_S = 60
const CLOCK_TOLERANCE_S = 30

export interface EdgeIdentity {
  /** Control-plane user id of the owner. */
  sub: string
  /** The team member who asks; null: the owner. */
  member: string | null
  memberName: string | null
  memberEmail: string | null
  /** As it was when they opened the box; the report's answer is newer. Null from older edges. */
  memberRole: "admin" | "member" | null
  /** When they opened the box from the panel; null from older edges. */
  openedAt: Date | null
}

/**
 * Verifies the token the edge adds to every forwarded request against the pinned edge key.
 * Null when it is missing or invalid.
 */
export async function verifyEdgeIdentity(
  token: string | null,
  cloud: Pick<CloudConfig, "boxId" | "edge">,
  now = new Date(),
): Promise<EdgeIdentity | null> {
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
    const { memberRole: role, openedAt } = payload
    return {
      sub: payload.sub,
      member: text(payload.member),
      memberName: text(payload.memberName),
      memberEmail: text(payload.memberEmail),
      memberRole: role === "admin" || role === "member" ? role : null,
      openedAt: typeof openedAt === "number" ? new Date(openedAt * 1000) : null,
    }
  } catch (err) {
    if (err instanceof errors.JOSEError) return null
    throw err
  }
}
