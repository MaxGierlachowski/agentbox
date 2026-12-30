import { z } from "zod"
import { MemberRole } from "./domain"

/**
 * Signing in to the apps with an Agentbox account (ADR 0026). The app speaks the same two routes with Agentbox Cloud
 * and with a box of its own, whose side is packages/contract/src/signin.ts: no code is shared between the two, so
 * change both (a test in e2e compares them).
 *
 * All of them are open for every origin (`Access-Control-Allow-Origin: *`) and neither read nor set a cookie:
 * - Worker: `GET /.well-known/agentbox`, `POST /api/signin`, `POST /api/signin/start`, `POST /api/signin/finish`
 * - Edge, at the host of a box: `POST /.edge/device`; `GET /.well-known/agentbox` and `POST /api/signin` go through to
 *   the box, for people who are on that box only
 *
 * Bodies are never logged. No answer is a 401 or 403, on those the apps sign the device out.
 */
export const EDGE_DEVICE_PATH = "/.edge/device"

/** `GET /.well-known/agentbox` */
export const SignInServer = z.object({
  v: z.literal(1),
  kind: z.enum(["cloud", "box"]),
  name: z.string(),
})
export type SignInServer = z.infer<typeof SignInServer>

/** The device names its own lasting iroh id. */
export const NewDevice = z.object({
  irohId: z.string().regex(/^[0-9a-f]{64}$/),
  name: z.string().trim().min(1).max(100),
  kind: z.enum(["phone", "laptop", "other"]),
})
export type NewDevice = z.infer<typeof NewDevice>

/** `POST /api/signin` */
export const DeviceSignIn = z.object({
  login: z.string().trim().toLowerCase().min(1).max(200),
  password: z.string().min(1).max(1000),
  device: NewDevice,
})
export type DeviceSignIn = z.infer<typeof DeviceSignIn>

/** Every box the person may use, in all of their teams. */
export const SignInBox = z.object({
  id: z.string(),
  name: z.string(),
  team: z.string(),
  /** `<name>.<box domain>`: the ticket goes to `https://<host>/.edge/device`. */
  host: z.string(),
  ready: z.boolean(),
  /** Null while the box is not ready. */
  ticket: z.string().nullable(),
})
export type SignInBox = z.infer<typeof SignInBox>
/** The answer of the Worker to `/api/signin` and `/api/signin/finish`. */
export const CloudSignedIn = z.object({
  person: z.object({ name: z.string() }),
  boxes: z.array(SignInBox),
})
export type CloudSignedIn = z.infer<typeof CloudSignedIn>

/**
 * `POST /api/signin/start`: signing in in the browser, for a second factor, a passkey or an account without a
 * password. The app shows `code` and opens `url`, the page `/connect` of the panel.
 */
export const BrowserSignIn = z.object({
  device: NewDevice,
  /** base64url of the SHA-256 of `verifier`. */
  challenge: z.string().regex(/^[\w-]{43}$/),
})
export type BrowserSignIn = z.infer<typeof BrowserSignIn>
export const BrowserSignInStarted = z.object({
  id: z.string(),
  /** Four digits, to enter on the page. */
  code: z.string().regex(/^\d{4}$/),
  url: z.string(),
  /** After ten minutes. */
  expiresAt: z.iso.datetime(),
})
export type BrowserSignInStarted = z.infer<typeof BrowserSignInStarted>
/** `POST /api/signin/finish`: 202 with `{pending: true}` until it is confirmed, then once `CloudSignedIn`. */
export const BrowserSignInFinish = z.object({
  id: z.string().min(1).max(100),
  verifier: z.string().regex(/^[\w-]{43,128}$/),
})
export type BrowserSignInFinish = z.infer<typeof BrowserSignInFinish>

/** What `/connect` shows before somebody confirms, and what it sends then. */
export const ConnectRequest = z.object({
  device: NewDevice.pick({ name: true, kind: true }),
  expiresAt: z.iso.datetime(),
})
export type ConnectRequest = z.infer<typeof ConnectRequest>
export const ConnectConfirm = z.object({
  id: z.string().max(100),
  code: z.string().regex(/^\d{4}$/),
})
export type ConnectConfirm = z.infer<typeof ConnectConfirm>

/** JWT `typ`, so that a link of the panel never passes as one of these, nor the other way round. */
export const DEVICE_TICKET_TYP = "device-ticket"
export const DEVICE_TICKET_TTL_SECONDS = 300

/** Claims besides `iss` (control plane), `aud` (box host), `iat` and `exp`. Works once, for this device only. */
export const DeviceTicket = z.object({
  jti: z.string().min(1),
  /** As in `OpenTicket`: the owner of the box, and who it is when that is somebody of the team. */
  sub: z.string().min(1),
  member: z.string().min(1).optional(),
  memberName: z.string().optional(),
  memberRole: MemberRole.optional(),
  memberEmail: z.string().optional(),
  boxId: z.string().min(1),
  /** The box's iroh endpoint id. */
  endpointId: NewDevice.shape.irohId,
  /** The edge gives it to `devices/add` of the box. */
  device: NewDevice,
})
export type DeviceTicket = z.infer<typeof DeviceTicket>

/** `POST /.edge/device`. The edge answers with what `devices/add` of the box answered. */
export const EdgeDeviceRequest = z.object({ ticket: z.string().min(1).max(8192) })
export type EdgeDeviceRequest = z.infer<typeof EdgeDeviceRequest>

/** How the device reaches the box from then on. */
export const BoxConnection = z.object({
  name: z.string(),
  endpointId: z.string(),
  base: z.string(),
  /** Null: the public relays of iroh. `token`: an own relay that asks for one; it never goes into a log. */
  relay: z.object({ url: z.string(), token: z.string().optional() }).nullable(),
})
export type BoxConnection = z.infer<typeof BoxConnection>
export const SignedIn = z.object({
  person: z.object({ id: z.string(), name: z.string() }),
  box: BoxConnection,
})
export type SignedIn = z.infer<typeof SignedIn>

/** Status of each refusal; the body is `SignInRefusal`. */
export const SIGN_IN_REFUSALS = {
  /** Wrong password, or no such account: the same text after the same time. */
  password: 400,
  /** Only after the right password: this account has to sign in in the browser. */
  browser: 400,
  /** `Retry-After` has the seconds. */
  wait: 429,
  /** Only after the right password. */
  suspended: 409,
  /** From the box: the iroh id belongs to somebody else there. */
  other_person: 409,
  /** From the edge: the box does not know `devices/add` yet. */
  update: 409,
  /** Used, expired, for another box or device, no access any more; also an unknown `id` of `/finish`. */
  ticket: 404,
} as const
export type SignInReason = keyof typeof SIGN_IN_REFUSALS
export const SignInRefusal = z.object({
  error: z.string(),
  reason: z.enum(Object.keys(SIGN_IN_REFUSALS) as [SignInReason, ...SignInReason[]]),
})
export type SignInRefusal = z.infer<typeof SignInRefusal>
