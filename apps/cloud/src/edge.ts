import {
  DEVICE_TICKET_TTL_SECONDS,
  DEVICE_TICKET_TYP,
  type DeviceTicket,
  EDGE_OPEN_PATH,
  EdgeIdentity,
  edgeIdentityPath,
  OPEN_TICKET_TTL_SECONDS,
  OPEN_TICKET_TYP,
  type OpenTicket,
} from "@workspace/cloud-contract"
import { SignJWT } from "jose"
import type { ClaimKey } from "./claim"
import type { Ctx } from "./ctx"
import { newId } from "./lib/crypto"

/** The edge a new box has to trust; empty while no edge is configured. */
export async function edgeFor(ctx: Ctx, boxId: string) {
  const publicKey = ctx.cfg.edgePublicKey
  if (!publicKey) return { publicKey: "", endpointId: "" }
  const res = await ctx.http(`https://${ctx.cfg.boxDomain}${edgeIdentityPath(boxId)}`)
  if (!res.ok) throw new Error(`edge answered ${res.status}`)
  const { endpointId } = EdgeIdentity.parse(await res.json())
  return { publicKey, endpointId }
}

/** A single-use ticket for the edge, for the box at `host`. */
async function signTicket(
  ctx: Ctx,
  key: ClaimKey,
  { typ, host, ttl }: { typ: string; host: string; ttl: number },
  { sub, ...claims }: { sub: string },
) {
  const iat = Math.floor(ctx.now() / 1000)
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", typ })
    .setIssuer(ctx.cfg.appUrl)
    .setAudience(host)
    .setSubject(sub)
    .setIssuedAt(iat)
    .setExpirationTime(iat + ttl)
    .setJti(newId("opn"))
    .sign(key.privateKey)
}

/** Lets the edge add this one device to this one box, for the person in it. */
export const deviceTicket = (
  ctx: Ctx,
  key: ClaimKey,
  host: string,
  input: Omit<DeviceTicket, "jti">,
) => signTicket(ctx, key, { typ: DEVICE_TICKET_TYP, host, ttl: DEVICE_TICKET_TTL_SECONDS }, input)

/** A single-use link that signs the user in on the edge for this one box. */
export async function openLink(
  ctx: Ctx,
  key: ClaimKey,
  host: string,
  input: Omit<OpenTicket, "jti">,
) {
  const use = { typ: OPEN_TICKET_TYP, host, ttl: OPEN_TICKET_TTL_SECONDS }
  return `https://${host}${EDGE_OPEN_PATH}?ticket=${await signTicket(ctx, key, use, input)}`
}
