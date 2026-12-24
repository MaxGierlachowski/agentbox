import {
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

/** A single-use link that signs the user in on the edge for this one box. */
export async function openLink(
  ctx: Ctx,
  key: ClaimKey,
  host: string,
  input: Omit<OpenTicket, "jti">,
) {
  const { sub, ...claims } = input
  const iat = Math.floor(ctx.now() / 1000)
  const ticket = await new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", typ: OPEN_TICKET_TYP })
    .setIssuer(ctx.cfg.appUrl)
    .setAudience(host)
    .setSubject(sub)
    .setIssuedAt(iat)
    .setExpirationTime(iat + OPEN_TICKET_TTL_SECONDS)
    .setJti(newId("opn"))
    .sign(key.privateKey)
  return `https://${host}${EDGE_OPEN_PATH}?ticket=${ticket}`
}
