import { z } from "zod"
import { PersonRef } from "./members"
import { BOX_STATES, PEER_LIMITS } from "./peer"
import { BoxConnection } from "./signin"

// Connecting two boxes (ADR 0028). What they tell each other afterwards is in peer.ts.

/**
 * The switch for all of it. Off: every way is a 404, no key of another box gets in and no app shows anything.
 * One box can have it on before the others: `[features] boxes = true` in its config.toml.
 */
export const BOXES_ON = true

/** What the one-time key of a link for a box reaches over iroh, and nothing else. */
export const BOX_INVITE_KEY_PATHS = [
  "/api/peer/look",
  "/api/peer/join",
  "/api/peer/reveal",
] as const
/** What the key of a connected box reaches, and nothing else. */
export const BOX_KEY_PATHS = [
  "/api/peer/ready",
  "/api/peer/messages",
  "/api/peer/hello",
  "/api/peer/end",
] as const

const BoxName = z.string().trim().min(1).max(PEER_LIMITS.name)
const IrohId = z.string().regex(/^[0-9a-f]{64}$/)
const Code = z.string().min(16).max(200)
const Version = z.number().int().min(1)

// ---- between two boxes, `/api/peer/*` --------------------------------------------------------

/** How the other box is reached. Never in a log: `relay` can hold an access key. */
export const PeerBox = z.object({
  name: BoxName,
  endpointId: IrohId,
  relay: BoxConnection.shape.relay,
})
export type PeerBox = z.infer<typeof PeerBox>

export const PeerLook = z.object({ v: Version, code: Code })
/** Who is behind a link. */
export const BoxOffer = z.object({
  name: z.string(),
  person: z.string(),
  expiresAt: z.iso.datetime(),
})
export type BoxOffer = z.infer<typeof BoxOffer>
export const PeerLookAnswer = BoxOffer.extend({ v: Version })

const Side = z.object({ v: Version, box: PeerBox, person: BoxName })
/**
 * Uses the link up. `commit`: the SHA-256 (hex) of the iroh id this side will call with. It says which one only after it
 * has the other's (`PeerReveal`), so that nobody in between can try keys until the six digits match on both boxes.
 */
export const PeerJoin = Side.extend({ code: Code, commit: IrohId })
export type PeerJoin = z.infer<typeof PeerJoin>
/** `key`: the iroh id the inviting side will call with, made for this connection after `commit` came in. */
export const PeerJoined = Side.extend({ key: IrohId })
export type PeerJoined = z.infer<typeof PeerJoined>
/** The iroh id behind `commit`. Nothing flows before somebody on the inviting box confirms. */
export const PeerReveal = z.object({ v: Version, code: Code, key: IrohId })
export type PeerReveal = z.infer<typeof PeerReveal>

/** Something changed, or the box is back: whoever gets it sends what is waiting. */
export const PeerHello = z.object({ v: Version, box: PeerBox, person: BoxName })
export type PeerHello = z.infer<typeof PeerHello>
/** `ready` (confirmed) and `end` (disconnected). */
export const PeerPlain = z.object({ v: Version })

// ---- for people ------------------------------------------------------------------------------

/** Why connecting does not work: the `code` of the error (409), and `reason` in `/api/peer/look|join|reveal`. */
export const BOX_REFUSALS = {
  unknown: "This link does not exist. Check that you copied all of it.",
  expired: "This link has expired. Ask for a new one.",
  used: "This link was already used. Ask for a new one.",
  revoked: "This link was taken back. Ask for a new one.",
  own: "This link is from this Agentbox. Open it on the other one.",
  connected: "These two Agentboxes are already connected.",
  offline: "The other Agentbox does not answer. Check that it is on, then try again.",
  outdated: "The other Agentbox needs an update first.",
  update: "This Agentbox needs an update first.",
  full: "This Agentbox has 50 connections, more are not possible. Disconnect one first.",
} as const
export type BoxRefusal = keyof typeof BOX_REFUSALS
/** Connections of one box, open links included: the relay of the Cloud knows 500 ids per box (ADR 0028). */
export const MAX_BOXES = 50
export const BOX_REFUSAL_STATUS = 409

/** Whose box it is, as somebody here said. Only shown, it gives no rights. */
export const BoxRelation = z.enum(["own", "team"])
export type BoxRelation = z.infer<typeof BoxRelation>

export const LinkedBoxDetails = z.object({
  /** The name the other box gave itself. */
  ownName: z.string(),
  /** The name given to it here. */
  label: z.string().nullable(),
  relation: BoxRelation,
  /** Who is in charge over there. */
  person: z.string().nullable(),
  /** Who is in charge here. */
  contact: PersonRef.nullable(),
  invitedBy: PersonRef.nullable(),
  /** Six digits both sides show, while the state is `confirm` or `waiting`. */
  code: z
    .string()
    .regex(/^\d{6}$/)
    .nullable(),
  seenAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  /** Of the link, while the state is `invited`. */
  expiresAt: z.iso.datetime().nullable(),
  endedAt: z.iso.datetime().nullable(),
})

/** Another box, or a link that is out for one. */
export const Connected = z.object({
  id: z.string(),
  /** Empty while nobody took the link. */
  name: z.string(),
  state: z.enum(BOX_STATES),
  /** Whether the last try reached it; null while nothing was tried. */
  online: z.boolean().nullable(),
  outdated: z.boolean(),
  /** Only for people with `boxes.connect`; the others see only `active` and `ended` ones, without this. */
  details: LinkedBoxDetails.nullable(),
})
export type Connected = z.infer<typeof Connected>

/** The only answer that ever holds the link: the box keeps just a hash. */
export const BoxInvite = z.object({ box: Connected, link: z.string() })
export type BoxInvite = z.infer<typeof BoxInvite>

/** What somebody pasted or scanned. Never in a log, an error or an address. */
export const BoxLink = z.object({ link: z.string().trim().min(1).max(2000) })

/** `relation`: `team` when left out. */
export const BoxAccept = BoxLink.extend({ relation: BoxRelation.optional() })

export const BoxChanges = z.object({
  id: z.string(),
  /** Null: back to the name it gave itself. */
  label: BoxName.nullable().optional(),
  /** Id of the person in charge here. */
  contact: z.string().optional(),
  relation: BoxRelation.optional(),
})
