/**
 * What two connected boxes say to each other (ADR 0028). Both servers of a box check it with this file: agentbox-ui
 * holds a copy as shared/peer.ts, so it imports nothing. Everything in here comes from another box: a question is
 * never an order, and names and texts are data.
 */

/** Goes up only when an older box would get something wrong. Fields it does not know are left out. */
export const PEER_VERSION = 1

export const PEER_LIMITS = {
  /** Bytes of one text. */
  text: 32 * 1024,
  card: 200,
  name: 60,
  /** In one `POST /api/peer/messages`. */
  messages: 20,
  /** New questions per connection and direction in 24 hours, counted by the box that gets them. */
  questionsPerDay: 20,
  /** Messages of an Ace in a row in one question; then a person has to write. */
  aceInARow: 6,
  /** Then an open question runs out, and an undelivered message is given up. */
  days: 7,
} as const

/** The names follow A2A 1.0. */
export const QUESTION_STATES = [
  /** The person over there has to answer, or nothing over there has looked at it yet. */
  "open",
  /** Ace over there looks whether he may answer himself, and suggests something to the person. */
  "working",
  /** The other side asked back; the one who asked has to write. */
  "input",
  "answered",
  "declined",
  "cancelled",
  "expired",
] as const
export type QuestionState = (typeof QUESTION_STATES)[number]
export const isOver = (state: QuestionState) =>
  state === "answered" || state === "declined" || state === "cancelled" || state === "expired"

/** `asker` and `answerer`: the side that asked the question, and the other one. */
export type PeerSide = "asker" | "answerer"
/** `seen`: Ace over there has begun. `waiting`: he is done, now it is up to the person. Both without a text. */
export const PEER_MESSAGE_TYPES = [
  "ask",
  "text",
  "answer",
  "decline",
  "cancel",
  "seen",
  "waiting",
] as const
export type PeerMessageType = (typeof PEER_MESSAGE_TYPES)[number]

export type PeerMessage = {
  /** UUID, made by the box that sends it. The same id twice is the same message, sent again. */
  id: string
  /** UUID of the question. An `ask` makes a new one. */
  question: string
  /** ISO time on the clock of the box that sends it. */
  at: string
  /** Set by the sending box from who is signed in, never from a text. */
  from: { kind: "ace" | "person"; name: string }
  type: PeerMessageType
  /** Only on `ask`. Decisions are only ever made by a person. */
  kind?: "question" | "decision"
  text?: string
  /** Title of the card it is about, only on `ask` and only when the person let it stand. */
  card?: string
  /** Only on the `answer` to a decision. */
  decision?: "yes" | "no"
  /** Only on an `answer` of Ace: the person who sent what he suggested, or who released what it is made of. */
  by?: string
  /** Only on an `answer` of Ace: he sent it himself, from what `by` released. */
  released?: boolean
  /** The question after this message. */
  state: QuestionState
}

/** Who may send what, and what the question is afterwards. */
const STEPS: Record<
  Exclude<PeerMessageType, "ask">,
  { by: PeerSide | "both"; next: QuestionState }
> = {
  text: { by: "both", next: "input" },
  answer: { by: "answerer", next: "answered" },
  decline: { by: "answerer", next: "declined" },
  cancel: { by: "asker", next: "cancelled" },
  seen: { by: "answerer", next: "working" },
  waiting: { by: "answerer", next: "open" },
}

/** The question after a message, null when this message may not come now. `null` as state: there is none yet. */
export function stateAfter(
  state: QuestionState | null,
  type: PeerMessageType,
  by: PeerSide,
): QuestionState | null {
  if (type === "ask") return state === null && by === "asker" ? "open" : null
  if (state === null || isOver(state)) return null
  const step = STEPS[type]
  if (step.by !== "both" && step.by !== by) return null
  // What the asker adds puts the question back to the other side.
  if (type === "text" && by === "asker") return state === "input" ? "open" : state
  // What Ace does does not take back that they asked.
  if ((type === "seen" || type === "waiting") && state === "input") return state
  return step.next
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/
export const bytesOf = (text: string) => new TextEncoder().encode(text).length
const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
  list.includes(value as T)

/** A name or title from another box: one line, no control or direction characters. Null when nothing is left. */
export function plainLine(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null
  const line = value
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
  return Array.from(line).slice(0, max).join("").trim() || null
}

/** Reads a message of another box; null when it is none. Only known fields come through. */
export function readPeerMessage(value: unknown): PeerMessage | null {
  if (typeof value !== "object" || value === null) return null
  const m = value as Record<string, unknown>
  const from = (m.from ?? {}) as Record<string, unknown>
  const name = plainLine(from.name, PEER_LIMITS.name)
  const { id, question, at, type, kind, text, decision, state } = m
  if (typeof id !== "string" || !UUID.test(id)) return null
  if (typeof question !== "string" || !UUID.test(question)) return null
  if (typeof at !== "string" || !ISO.test(at) || Number.isNaN(Date.parse(at))) return null
  if (!name || !oneOf(["ace", "person"] as const, from.kind)) return null
  if (!oneOf(PEER_MESSAGE_TYPES, type) || !oneOf(QUESTION_STATES, state)) return null
  const message: PeerMessage = {
    ...{ id, question, at, type, state },
    from: { kind: from.kind, name },
  }
  if (text !== undefined && typeof text !== "string") return null
  if (text && bytesOf(text) > PEER_LIMITS.text) return null
  if (text?.trim() && type !== "seen" && type !== "waiting") message.text = text
  if (type === "ask") {
    if (!oneOf(["question", "decision"] as const, kind)) return null
    message.kind = kind
    const card = plainLine(m.card, PEER_LIMITS.card)
    if (card) message.card = card
  }
  if (type === "answer") {
    if (oneOf(["yes", "no"] as const, decision)) message.decision = decision
    // A decision is made by a person, whatever the other box says.
    if (message.decision && from.kind !== "person") return null
    if (from.kind === "ace") {
      const by = plainLine(m.by, PEER_LIMITS.name)
      if (!by) return null
      message.by = by
      if (m.released === true) message.released = true
    }
  }
  const needsText = type === "ask" || type === "text" || (type === "answer" && !message.decision)
  return needsText && !message.text ? null : message
}

// ---- the link for another box -------------------------------------------------------------

/** What a link for another box holds. `code` and `key` work once and are secret, and so is the relay's token. */
export type BoxLinkParts = {
  endpointId: string
  code: string
  /** One-time iroh secret key, hex. */
  key: string
  relay: { url: string; token?: string } | null
}

/** `<web app>/#box=<code>&at=<endpoint id>&key=<key>[&relay=<url>[&rt=<token>]]`. Apps from before it ignore it. */
export function writeBoxLink(app: string, { endpointId, code, key, relay }: BoxLinkParts) {
  const parts = new URLSearchParams({ box: code, at: endpointId, key })
  if (relay) parts.set("relay", relay.url)
  if (relay?.token) parts.set("rt", relay.token)
  return `${app.replace(/\/$/, "")}/#${parts}`
}

/** Reads what somebody pasted or scanned; null when it is no link for another box. */
export function readBoxLink(text: string): BoxLinkParts | null {
  const parts = new URLSearchParams(text.trim().split("#")[1] ?? "")
  const [code, endpointId, key, url, token] = ["box", "at", "key", "relay", "rt"].map(
    (name) => parts.get(name) ?? "",
  )
  const HEX = /^[0-9a-f]{64}$/
  if (!code || !HEX.test(endpointId ?? "") || !HEX.test(key ?? "")) return null
  const relay = url ? { url, ...(token && { token }) } : null
  return { endpointId: endpointId as string, code, key: key as string, relay }
}

// ---- answers -------------------------------------------------------------------------------

/** Why a box does not take a message. It is not sent again. */
export const MESSAGE_REFUSALS = [
  /** Not readable, or too long. */
  "invalid",
  /** `questionsPerDay` is reached. */
  "limit",
  /** `aceInARow` is reached. */
  "ace_turns",
  /** The question is over, unknown, or this side may not send this now. */
  "closed",
  /** The same id came before with something else in it. */
  "changed",
] as const
export type MessageRefusal = (typeof MESSAGE_REFUSALS)[number]
/** One per message that was dealt with. A message without a result is sent again later. */
export type MessageResult =
  | { id: string; result: "ok" | "known" }
  | { id: string; result: "refused"; reason: MessageRefusal }
/** `POST /api/peer/messages`. */
export type PeerMessages = { v: number; messages: PeerMessage[] }
export type MessageResults = { results: MessageResult[] }

// ---- between agentbox and agentbox-ui on one box -------------------------------------------

/**
 * `invited`: the link is out and nobody took it. `confirm`: the other box took it, somebody here compares the code.
 * `waiting`: this box took a link, somebody over there compares the code. Messages flow only while `active`.
 */
export const BOX_STATES = ["invited", "confirm", "waiting", "active", "ended"] as const
export type BoxState = (typeof BOX_STATES)[number]

/** A connection as agentbox tells agentbox-ui about it. */
export type LinkedBox = {
  id: string
  /** The name given on this box, else the one the other box has. */
  name: string
  state: BoxState
  /** Who is in charge over there, by name. */
  person: string | null
  /** Id of the person in charge here. Suspended or gone: the owner. */
  contact: string | null
  /** Whether the last try reached it; null while nothing was tried. */
  online: boolean | null
  /** ISO time of its last answer or call. */
  seenAt: string | null
  /** It is too old, or has connecting switched off. */
  outdated: boolean
}

/**
 * agentbox → agentbox-ui, `POST /api/internal/boxes` with the proxy secret: all connections after a start or change,
 * messages of another box (answered with `MessageResults`), or what became of messages sent before.
 */
export type BoxNews =
  | { connections: LinkedBox[] }
  | { connection: string; messages: PeerMessage[] }
  | { connection: string; results: MessageResult[] }

/**
 * agentbox-ui → agentbox, `POST /api/internal/boxes/send` with the proxy secret and without `X-Agentbox-Via`.
 * Answers `{ ok: true }` once it is on the disk, 409 when the connection is not `active`.
 * `GET /api/internal/boxes` answers `{ connections: LinkedBox[] }`.
 */
export type BoxSend = { connection: string; message: PeerMessage }
