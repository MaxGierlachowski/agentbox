import { createPrivateKey, createPublicKey, hkdfSync } from "node:crypto"
import { SignJWT } from "jose"
import type { Session } from "./session"

/** Header, `typ` and lifetime the box expects (apps/agentbox/src/cloud/edge.ts). */
export const IDENTITY_HEADER = "x-agentbox-edge-identity"
const IDENTITY_TYP = "edge-identity"
const IDENTITY_TTL_SECONDS = 60

const PKCS8_ED25519 = Buffer.from("302e020100300506032b657004220420", "hex")

function ed25519(seed: Uint8Array) {
  const der = Buffer.concat([PKCS8_ED25519, seed])
  const privateKey = createPrivateKey({ key: der, format: "der", type: "pkcs8" })
  const { x = "" } = createPublicKey(privateKey).export({ format: "jwk" })
  return { privateKey, publicKey: x }
}

/** All keys of the edge, derived from one secret so the service needs no storage. */
export function deriveKeys(secret: string) {
  const derive = (purpose: string) =>
    new Uint8Array(hkdfSync("sha256", secret, "agentbox-cloud-edge", purpose, 32))
  const identity = ed25519(derive("identity"))
  const irohSeed = (boxId: string) => derive(`iroh:${boxId}`)

  return {
    /** Pinned on every box and set as the Worker's EDGE_PUBLIC_KEY. */
    publicKey: identity.publicKey,
    session: derive("session"),
    /** One iroh identity per box: two connections with the same one would fight over the relay. */
    irohSecret: (boxId: string) => Buffer.from(irohSeed(boxId)).toString("hex"),
    irohEndpointId: (boxId: string) =>
      Buffer.from(ed25519(irohSeed(boxId)).publicKey, "base64url").toString("hex"),
    /** Tells the box that a request is from its owner, or from `member` of their team (ADR 0016). */
    signIdentity: ({ boxId, sub, member, memberName, memberRole, memberEmail, iat }: Session) =>
      new SignJWT({ member, memberName, memberRole, memberEmail, openedAt: iat })
        .setProtectedHeader({ alg: "EdDSA", typ: IDENTITY_TYP })
        .setAudience(boxId)
        .setSubject(sub)
        .setIssuedAt()
        .setExpirationTime(`${IDENTITY_TTL_SECONDS}s`)
        .sign(identity.privateKey),
  }
}

export type Keys = ReturnType<typeof deriveKeys>
