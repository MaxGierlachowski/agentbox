// Time and randomness come in from outside so tests can run the whole lifecycle deterministically.
import { randomBytes } from "node:crypto"

export interface Clock {
  now(): Date
}

export interface Ids {
  /** Database id with a type prefix, e.g. `box_k3j…`. */
  id(prefix: string): string
  /** DNS label for `<slug>.box.<domain>`. */
  slug(): string
  /** Unguessable token (claim jti, session cookie). */
  secret(): string
}

export const systemClock: Clock = { now: () => new Date() }

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789"
const random = (n: number) =>
  Array.from(randomBytes(n), (b) => ALPHABET[b % ALPHABET.length]).join("")

export const randomIds: Ids = {
  id: (prefix) => `${prefix}_${random(16)}`,
  // Starts with a letter so it is a valid hostname label everywhere.
  slug: () => `b${random(11)}`,
  secret: () => randomBytes(32).toString("base64url"),
}

export const seconds = (d: Date) => Math.floor(d.getTime() / 1000)
