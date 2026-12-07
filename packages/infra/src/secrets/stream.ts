import * as age from "age-encryption"

/** First bytes of every binary age file. */
export const AGE_HEADER = "age-encryption.org/v1\n"

export const newAgeIdentity = () => age.generateX25519Identity()

export const ageRecipient = (identity: string) => age.identityToRecipient(identity)

/** Throws unless `recipient` is an age recipient (`age1…`, a public key). */
export function assertAgeRecipient(recipient: string) {
  try {
    new age.Encrypter().addRecipient(recipient)
  } catch {
    throw new Error(`Not an age recipient: "${recipient.slice(0, 12)}…" (expected age1…)`)
  }
}

/** Streams `input` encrypted to every recipient (any one of their identities decrypts it). */
export async function encryptStream(input: ReadableStream<Uint8Array>, recipients: string[]) {
  if (!recipients.length) throw new Error("No age recipient to encrypt to")
  const e = new age.Encrypter()
  for (const r of recipients) {
    assertAgeRecipient(r)
    e.addRecipient(r)
  }
  return e.encrypt(input)
}

/** Streams the plaintext of an age file; fails on the first chunk if no identity matches. */
export async function decryptStream(input: ReadableStream<Uint8Array>, identities: string[]) {
  const d = new age.Decrypter()
  for (const i of identities) d.addIdentity(i)
  return d.decrypt(input)
}

/** AGE-SECRET-KEY-… lines of an age identity file (comments and blank lines are skipped). */
export function parseAgeIdentities(text: string) {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("AGE-SECRET-KEY-"))
}
