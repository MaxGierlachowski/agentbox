// Minisign (https://jedisct1.github.io/minisign/) keys and signatures with node:crypto Ed25519, so
// neither CI nor the box needs the minisign tool. Signatures are the prehashed kind ("ED": Ed25519
// over BLAKE2b-512 of the file) that `minisign -Vm` verifies; install.sh checks the same format with
// openssl. ADR 0020.
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
} from "node:crypto"

const SPKI = Buffer.from("302a300506032b6570032100", "hex")
const PKCS8 = Buffer.from("302e020100300506032b657004220420", "hex")

export interface KeyPair {
  /** The public key line (base64), as `minisign.pub` holds it on its second line. */
  publicKey: string
  /** Unencrypted minisign secret key file (`minisign -G -W` format). */
  secretKey: string
}

const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64")
const blake2b256 = (...parts: Uint8Array[]) => {
  const h = createHash("blake2b256")
  for (const p of parts) h.update(p)
  return h.digest()
}
const keyIdHex = (id: Uint8Array) => Buffer.from(id).reverse().toString("hex").toUpperCase()

export function generateKeys(): KeyPair {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519")
  const seed = privateKey.export({ format: "der", type: "pkcs8" }).subarray(PKCS8.length)
  const pk = publicKey.export({ format: "der", type: "spki" }).subarray(SPKI.length)
  const id = crypto.getRandomValues(new Uint8Array(8))
  const sk = Buffer.concat([seed, pk])
  const chk = blake2b256(Buffer.from("Ed"), id, sk)
  // sig_alg, kdf_alg (none), chk_alg, salt, opslimit, memlimit, key id, secret key, checksum.
  const raw = Buffer.concat([Buffer.from("Ed\0\0B2"), Buffer.alloc(48), id, sk, chk])
  return {
    publicKey: b64(Buffer.concat([Buffer.from("Ed"), id, pk])),
    secretKey: `untrusted comment: minisign secret key ${keyIdHex(id)}\n${b64(raw)}\n`,
  }
}

/** The public key file for a key line. */
export const publicKeyFile = (publicKey: string) =>
  `untrusted comment: minisign public key ${keyIdHex(parsePublicKey(publicKey).id)}\n${publicKey}\n`

function parseSecretKey(file: string) {
  const line = file.trim().split("\n").at(-1) ?? ""
  const raw = Buffer.from(line, "base64")
  if (raw.length !== 158 || raw.subarray(0, 2).toString() !== "Ed")
    throw new Error("not a minisign secret key")
  if (raw[2] !== 0 || raw[3] !== 0)
    throw new Error(
      "encrypted minisign keys are not supported: use an unencrypted key (minisign -W)",
    )
  const id = raw.subarray(54, 62)
  const sk = raw.subarray(62, 126)
  // `minisign -G -W` leaves the checksum of an unencrypted key zeroed.
  const chk = raw.subarray(126)
  if (chk.some((b) => b !== 0) && !blake2b256(Buffer.from("Ed"), id, sk).equals(chk))
    throw new Error("minisign secret key checksum mismatch")
  const key = createPrivateKey({
    key: Buffer.concat([PKCS8, sk.subarray(0, 32)]),
    format: "der",
    type: "pkcs8",
  })
  return { id, key, publicKey: b64(Buffer.concat([Buffer.from("Ed"), id, sk.subarray(32)])) }
}

/** The public key line that belongs to a secret key file. */
export const publicKeyOf = (secretKey: string) => parseSecretKey(secretKey).publicKey

function parsePublicKey(line: string) {
  const raw = Buffer.from(line.trim(), "base64")
  if (raw.length !== 42 || raw.subarray(0, 2).toString() !== "Ed")
    throw new Error("not a minisign public key")
  const key = createPublicKey({
    key: Buffer.concat([SPKI, raw.subarray(10)]),
    format: "der",
    type: "spki",
  })
  return { id: raw.subarray(2, 10), key }
}

/** A `.minisig` for `data`; the trusted comment is signed too (tab separated, no newline). */
export function signFile(data: Uint8Array, secretKey: string, trustedComment: string) {
  if (/[\r\n]/.test(trustedComment)) throw new Error("trusted comment must be one line")
  const { id, key } = parseSecretKey(secretKey)
  const sig = sign(null, createHash("blake2b512").update(data).digest(), key)
  const global = sign(null, Buffer.concat([sig, Buffer.from(trustedComment)]), key)
  return [
    `untrusted comment: signature from minisign secret key ${keyIdHex(id)}`,
    b64(Buffer.concat([Buffer.from("ED"), id, sig])),
    `trusted comment: ${trustedComment}`,
    b64(global),
    "",
  ].join("\n")
}

/**
 * Checks a `.minisig` against the public key line; returns the trusted comment. Throws on any
 * mismatch (key id, signature, trusted comment). Only prehashed signatures are accepted.
 */
export function verifyFile(data: Uint8Array, minisig: string, publicKey: string) {
  const { id, key } = parsePublicKey(publicKey)
  const [, sigLine = "", commentLine = "", globalLine = ""] = minisig.split("\n")
  const raw = Buffer.from(sigLine.trim(), "base64")
  if (raw.length !== 74 || raw.subarray(0, 2).toString() !== "ED")
    throw new Error("not a prehashed minisign signature")
  if (!raw.subarray(2, 10).equals(id)) throw new Error("signed with another key")
  const sig = raw.subarray(10)
  if (!verify(null, createHash("blake2b512").update(data).digest(), key, sig))
    throw new Error("signature does not match")
  if (!commentLine.startsWith("trusted comment: ")) throw new Error("no trusted comment")
  const comment = commentLine.slice("trusted comment: ".length)
  const global = Buffer.from(globalLine.trim(), "base64")
  if (!verify(null, Buffer.concat([sig, Buffer.from(comment)]), key, global))
    throw new Error("trusted comment signature does not match")
  return comment
}
