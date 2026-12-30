import { z } from "zod"
import { NewDevice, PersonRef } from "./members"

// Signing in with a mail address or username and a password (ADR 0026). Agentbox Cloud answers the same two
// routes, see packages/cloud-contract/src/signin.ts: no code is shared between the two, so change both.

/** Open without a sign in and for every origin (`Access-Control-Allow-Origin: *`), never with a cookie. */
export const SIGN_IN_PATHS = ["/.well-known/agentbox", "/api/signin"] as const
/** What the one-time key of an invitation reaches over iroh, and nothing else. */
export const INVITE_KEY_PATHS = [
  "/hermes/api/join/look",
  "/hermes/api/join/redeem",
  "/hermes/api/join/password",
] as const
/** What the key of the sign-in service (`signin/makeKey`) reaches over iroh, and nothing else. */
export const SERVICE_KEY_PATHS = SIGN_IN_PATHS

/** `GET /.well-known/agentbox`: what answers at the address somebody entered as their server. */
export const SignInServer = z.object({
  v: z.literal(1),
  kind: z.enum(["cloud", "box"]),
  /** Name of the team. */
  name: z.string(),
})
export type SignInServer = z.infer<typeof SignInServer>

/** `POST /api/signin`. Over the iroh connection of a paired device at `/hermes/api/signin`, to change its person. */
export const SignInRequest = z.object({
  login: z.string().trim().toLowerCase().min(1).max(200),
  password: z.string().min(1).max(1000),
  device: NewDevice,
})
export type SignInRequest = z.infer<typeof SignInRequest>

/** How a device reaches the box from then on. */
export const BoxConnection = z.object({
  name: z.string(),
  endpointId: z.string(),
  /** Path of agentbox-ui on the box, `/hermes`. */
  base: z.string(),
  /** Null: the public relays of iroh. `token`: an own relay that asks for one; it never goes into a log. */
  relay: z.object({ url: z.string(), token: z.string().optional() }).nullable(),
})
export type BoxConnection = z.infer<typeof BoxConnection>
/** The device is in the list of the gateway when this comes; the gateway needs a few seconds to read it. */
export const SignedIn = z.object({ person: PersonRef, box: BoxConnection })
export type SignedIn = z.infer<typeof SignedIn>

/**
 * Status of each refusal of `/api/signin` and `devices/add` (there it is the `code`). Never 401 or 403, on
 * those the apps sign the device out.
 */
export const SIGN_IN_REFUSALS = {
  /** Wrong password, or nobody signs in with this: the same text after the same time. */
  password: 400,
  /** Too many wrong passwords. `Retry-After` has the seconds. */
  wait: 429,
  /** Only after the right password. */
  suspended: 409,
  /** The iroh id belongs to somebody else; only the device itself changes that, over its connection. */
  other_person: 409,
} as const
export type SignInReason = keyof typeof SIGN_IN_REFUSALS
export const SignInRefusal = z.object({
  error: z.string(),
  reason: z.enum(Object.keys(SIGN_IN_REFUSALS) as [SignInReason, ...SignInReason[]]),
})
export type SignInRefusal = z.infer<typeof SignInRefusal>

/** A host name with a dot, without `https://`, port or path. */
export const DoorDomain = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/)

/** Signing in from outside the own network on a self-hosted box: a domain of the owner that leads to the box. */
export const SignInDoor = z.object({
  /** Null: closed. Below it the box answers `SIGN_IN_PATHS` and leads `/` to the web app; the rest is 404. */
  domain: z.string().nullable(),
  /** Where the owner's proxy or tunnel sends it. */
  targets: z.object({ lan: z.string().nullable(), local: z.string() }),
  /** For the sign-in service on another server. The key itself is shown once. */
  key: z.object({ createdAt: z.iso.datetime() }).nullable(),
})
export type SignInDoor = z.infer<typeof SignInDoor>

/** `signin/checkDoor` calls the domain from the box and says what is missing. */
export const DoorCheck = z.object({
  /** `other`: something else answers there, or another box. */
  result: z.enum(["ok", "name", "unreachable", "certificate", "other"]),
  message: z.string(),
})
export type DoorCheck = z.infer<typeof DoorCheck>

/** Everything the sign-in service needs. The only answer that ever holds the key. */
export const ServiceKey = z.object({
  key: z.string(),
  endpointId: z.string(),
  relay: BoxConnection.shape.relay,
})
export type ServiceKey = z.infer<typeof ServiceKey>
