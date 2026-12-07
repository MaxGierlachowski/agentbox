// iroh identities: the edge's persistent key and the endpoint id the boxes trust.
import { createPrivateKey, createPublicKey, randomBytes } from "node:crypto"

/** An iroh endpoint id is the hex Ed25519 public key of its 32-byte secret key (hex). */
export function irohEndpointId(secretKey: string) {
  const seed = Buffer.from(secretKey, "hex")
  if (seed.length !== 32) throw new Error("an iroh secret key is 64 hex characters")
  const pkcs8 = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed])
  const spki = createPublicKey(createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" }))
  return spki.export({ format: "der", type: "spki" }).subarray(-32).toString("hex")
}

export function newIrohKey() {
  const secretKey = randomBytes(32).toString("hex")
  return { secretKey, endpointId: irohEndpointId(secretKey) }
}
