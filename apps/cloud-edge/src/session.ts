import {
  DEVICE_TICKET_TTL_SECONDS,
  DEVICE_TICKET_TYP,
  DeviceTicket,
  MemberRole,
  OPEN_TICKET_TTL_SECONDS,
  OPEN_TICKET_TYP,
  OpenTicket,
} from "@workspace/cloud-contract"
import { errors, importJWK, type JWTPayload, jwtVerify, SignJWT } from "jose"
import { z } from "zod"
import type { Config } from "./config"

/** `__Host-` keeps other boxes (sibling subdomains) from setting or reading it. */
export const SESSION_COOKIE = "__Host-agentbox_edge"
export const SESSION_TTL_SECONDS = 12 * 60 * 60
const SESSION_TYP = "edge-session"

const Session = z.object({
  sub: z.string(),
  member: z.string().optional(),
  memberName: z.string().optional(),
  memberRole: MemberRole.optional(),
  memberEmail: z.string().optional(),
  boxId: z.string(),
  endpointId: z.string(),
  /** When they opened the box from the panel (seconds). */
  iat: z.number().optional(),
})
export type Session = z.infer<typeof Session>

/** Null for a token that is not valid; other errors are bugs and pass through. */
async function verified<T>(verify: () => Promise<T>) {
  try {
    return await verify()
  } catch (err) {
    if (err instanceof errors.JOSEError || err instanceof z.ZodError) return null
    throw err
  }
}

/** Accepts each of the control plane's tickets once, and only for the host it was made for. */
function ticketReader<T extends { jti: string }>(
  cfg: Config,
  typ: string,
  ttl: number,
  claimsOf: (payload: JWTPayload) => T,
) {
  const used = new Map<string, number>()
  const key = importJWK({ kty: "OKP", crv: "Ed25519", x: cfg.CONTROL_PLANE_PUBLIC_KEY }, "EdDSA")
  return async (ticket: string, host: string) => {
    const claims = await verified(async () => {
      const { payload } = await jwtVerify(ticket, await key, {
        algorithms: ["EdDSA"],
        typ,
        issuer: cfg.APP_URL,
        audience: host,
        requiredClaims: ["exp", "iat"],
        maxTokenAge: ttl,
        clockTolerance: 5,
      })
      return claimsOf(payload)
    })
    const now = Date.now()
    for (const [jti, until] of used) if (until < now) used.delete(jti)
    if (!claims || used.has(claims.jti)) return null
    used.set(claims.jti, now + 2 * ttl * 1000)
    return claims
  }
}

export const openTicketReader = (cfg: Config) =>
  ticketReader(cfg, OPEN_TICKET_TYP, OPEN_TICKET_TTL_SECONDS, (p) => OpenTicket.parse(p))

/** `iat` stays in: the box takes it for when they signed in. */
export const deviceTicketReader = (cfg: Config) =>
  ticketReader(cfg, DEVICE_TICKET_TYP, DEVICE_TICKET_TTL_SECONDS, (p) => ({
    ...DeviceTicket.parse(p),
    iat: p.iat,
  }))

export function sessions(key: Uint8Array) {
  return {
    create: ({ sub, iat: _, ...user }: Session, host: string) =>
      new SignJWT(Session.omit({ sub: true, iat: true }).parse(user))
        .setProtectedHeader({ alg: "HS256", typ: SESSION_TYP })
        .setSubject(sub)
        .setAudience(host)
        .setIssuedAt()
        .setExpirationTime(`${SESSION_TTL_SECONDS}s`)
        .sign(key),
    read: (token: string, host: string) =>
      verified(async () => {
        const { payload } = await jwtVerify(token, key, {
          algorithms: ["HS256"],
          typ: SESSION_TYP,
          audience: host,
          requiredClaims: ["exp"],
        })
        return Session.parse(payload)
      }),
  }
}
