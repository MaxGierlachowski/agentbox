// Compact Ed25519 JWTs (alg EdDSA) with WebCrypto. Keys travel as base64url strings:
// the private key as PKCS#8, the public key as the raw 32 bytes.

const enc = new TextEncoder()
const dec = new TextDecoder()

export const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url")
const fromB64url = (s: string) => new Uint8Array(Buffer.from(s, "base64url"))

export interface KeyPair {
  privateKey: string
  publicKey: string
}

export async function generateKeyPair(): Promise<KeyPair> {
  const pair = (await crypto.subtle.generateKey("Ed25519", true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair
  return {
    privateKey: b64url(new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey))),
    publicKey: b64url(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))),
  }
}

/** The public key that belongs to a private key (so only the private key has to be stored). */
export async function publicKeyOf(privateKey: string) {
  const key = await crypto.subtle.importKey("pkcs8", fromB64url(privateKey), "Ed25519", true, [
    "sign",
  ])
  const jwk = await crypto.subtle.exportKey("jwk", key)
  if (!jwk.x) throw new Error("not an Ed25519 private key")
  return jwk.x
}

export async function sign(payload: Record<string, unknown>, privateKey: string) {
  const key = await crypto.subtle.importKey("pkcs8", fromB64url(privateKey), "Ed25519", false, [
    "sign",
  ])
  const head = b64url(enc.encode(JSON.stringify({ alg: "EdDSA", typ: "JWT" })))
  const body = b64url(enc.encode(JSON.stringify(payload)))
  const sig = await crypto.subtle.sign("Ed25519", key, enc.encode(`${head}.${body}`))
  return `${head}.${body}.${b64url(new Uint8Array(sig))}`
}

/** Checks the signature against any of the public keys (two during a key rotation). */
export async function verify(token: string, publicKeys: string[]): Promise<unknown> {
  const [head, body, sig] = token.split(".")
  if (!head || !body || !sig) throw new Error("malformed token")
  const header = JSON.parse(dec.decode(fromB64url(head))) as { alg?: string }
  if (header.alg !== "EdDSA") throw new Error("unexpected algorithm")
  for (const pub of publicKeys) {
    const key = await crypto.subtle.importKey("raw", fromB64url(pub), "Ed25519", false, ["verify"])
    if (await crypto.subtle.verify("Ed25519", key, fromB64url(sig), enc.encode(`${head}.${body}`)))
      return JSON.parse(dec.decode(fromB64url(body)))
  }
  throw new Error("bad signature")
}
