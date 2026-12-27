import { errors, importJWK, jwtVerify } from "jose"
import type { CloudConfig } from "./config"

const ALG = "EdDSA"
/** A claim token may live at most 24 h (ADR 0016). */
export const CLAIM_MAX_LIFETIME_S = 24 * 60 * 60
/** Allowed clock skew between the control plane and a freshly booted box. */
const CLOCK_TOLERANCE_S = 120

export interface CloudClaim {
  jti: string
  /** Control-plane user id. */
  sub: string
  email: string
  /** Empty when the account has none; the setup then asks. */
  name: string
}

/** A rejected claim; the message is safe to show (it never contains the token). */
export class ClaimError extends Error {}

/**
 * Verifies a claim token against the pinned control-plane key: EdDSA only, `iss` = control
 * plane, `aud` = this box, not expired or from the future, and at most 24 h between `iat` and
 * `exp`.
 */
export async function verifyClaimToken(
  token: string,
  cloud: Pick<CloudConfig, "boxId" | "controlPlane" | "publicKey">,
  now = new Date(),
): Promise<CloudClaim> {
  const key = await importJWK({ kty: "OKP", crv: "Ed25519", x: cloud.publicKey }, ALG)
  let payload: Awaited<ReturnType<typeof jwtVerify>>["payload"]
  try {
    ;({ payload } = await jwtVerify(token, key, {
      algorithms: [ALG],
      issuer: cloud.controlPlane,
      audience: cloud.boxId,
      requiredClaims: ["exp", "iat", "jti", "sub"],
      maxTokenAge: CLAIM_MAX_LIFETIME_S,
      clockTolerance: CLOCK_TOLERANCE_S,
      currentDate: now,
    }))
  } catch (err) {
    if (err instanceof errors.JOSEError) throw new ClaimError(`Invalid claim token: ${err.message}`)
    throw err
  }
  const { exp = 0, iat = 0, jti, sub, email, name } = payload
  if (exp - iat > CLAIM_MAX_LIFETIME_S)
    throw new ClaimError("Invalid claim token: lifetime exceeds 24 h")
  if (typeof email !== "string" || !/^[^\s@]+@[^\s@]+$/.test(email) || email.length > 200)
    throw new ClaimError("Invalid claim token: email missing")
  if (!jti || !sub || jti.length > 128 || sub.length > 128)
    throw new ClaimError("Invalid claim token: jti or sub malformed")
  const display = typeof name === "string" ? name.trim().slice(0, 100) : ""
  return { jti, sub, email: email.toLowerCase(), name: display }
}
