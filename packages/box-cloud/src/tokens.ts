// The two tokens the control plane hands a box (ADR 0016).
import { z } from "zod"
import { sign, verify } from "./jwt"

export const CLAIM_ISSUER = "agentbox-cloud"
export const EDGE_ISSUER = "agentbox-edge"
export const CLAIM_MAX_SECONDS = 24 * 3600
export const EDGE_MAX_SECONDS = 60
/** Header the edge adds to every request it forwards to a box. */
export const EDGE_IDENTITY_HEADER = "x-agentbox-edge-identity"

const base = z.object({
  iss: z.string(),
  aud: z.string().min(1),
  sub: z.string().min(1),
  iat: z.number().int(),
  exp: z.number().int(),
})

/** Single use: makes the signed-in cloud user the owner of a fresh box. */
export const ClaimToken = base.extend({ email: z.email(), jti: z.string().min(16) })
export type ClaimToken = z.infer<typeof ClaimToken>

/** Per request: the edge vouches that this user, signed in on the cloud, owns the box. */
export const EdgeIdentity = base.extend({ email: z.email() })
export type EdgeIdentity = z.infer<typeof EdgeIdentity>

const now = () => Math.floor(Date.now() / 1000)

interface Issue {
  boxId: string
  userId: string
  email: string
  privateKey: string
  at?: number
}

export function issueClaimToken(o: Issue & { jti: string; seconds?: number }) {
  const iat = o.at ?? now()
  const claims: ClaimToken = {
    iss: CLAIM_ISSUER,
    aud: o.boxId,
    sub: o.userId,
    email: o.email,
    jti: o.jti,
    iat,
    exp: iat + Math.min(o.seconds ?? CLAIM_MAX_SECONDS, CLAIM_MAX_SECONDS),
  }
  return sign(claims, o.privateKey)
}

export function issueEdgeIdentity(o: Issue) {
  const iat = o.at ?? now()
  const claims: EdgeIdentity = {
    iss: EDGE_ISSUER,
    aud: o.boxId,
    sub: o.userId,
    email: o.email,
    iat,
    exp: iat + EDGE_MAX_SECONDS,
  }
  return sign(claims, o.privateKey)
}

interface Check {
  boxId: string
  publicKeys: string[]
  at?: number
}

async function checked<T extends z.infer<typeof base>>(
  token: string,
  schema: z.ZodType<T>,
  issuer: string,
  maxSeconds: number,
  c: Check,
) {
  const claims = schema.parse(await verify(token, c.publicKeys))
  const t = c.at ?? now()
  if (claims.iss !== issuer) throw new Error("wrong issuer")
  if (claims.aud !== c.boxId) throw new Error("token is for another box")
  if (claims.exp <= t) throw new Error("token expired")
  // Small clock skew allowance; a token never lives longer than its kind allows.
  if (claims.iat > t + 30 || claims.exp - claims.iat > maxSeconds) throw new Error("bad lifetime")
  return claims
}

export const verifyClaimToken = (token: string, c: Check) =>
  checked(token, ClaimToken, CLAIM_ISSUER, CLAIM_MAX_SECONDS, c)

export const verifyEdgeIdentity = (token: string, c: Check) =>
  checked(token, EdgeIdentity, EDGE_ISSUER, EDGE_MAX_SECONDS, c)
