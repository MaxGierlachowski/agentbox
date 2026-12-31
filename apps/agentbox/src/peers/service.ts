import { createHash } from "node:crypto"
import {
  type BoxAccept,
  type BoxChanges,
  type BoxInvite,
  type BoxLinkParts,
  type BoxNews,
  type BoxOffer,
  type Connected,
  type LinkedBox,
  type MessageResult,
  PEER_LIMITS,
  PEER_VERSION,
  type PeerBox,
  type PeerHello,
  type PeerJoin,
  PeerJoined,
  PeerLookAnswer,
  type PeerMessage,
  type PeerReveal,
  plainLine,
  type Relay,
  readBoxLink,
  readPeerMessage,
  writeBoxLink,
} from "@workspace/contract"
import type { Db } from "@workspace/infra/db"
import { schema } from "@workspace/infra/db"
import type { SecretStore } from "@workspace/infra/secrets"
import { and, asc, eq, inArray, isNotNull } from "drizzle-orm"
import type { z } from "zod"
import type { DeviceService } from "../devices/service"
import type { ActivityLog } from "../members/activity"
import { LinkRefused, newKey } from "../members/links"
import type { People, Person } from "../members/people"
import { isRelayToken, relayUrl } from "../relay/env"
import { nameOf, type Peer, PeerBook } from "./book"
import { Courier, readResults } from "./courier"
import type { Dial, Line } from "./line"
import { BoxRefused, isBoxRefusal } from "./refusal"
import { NOTICES } from "./texts"

const { peerOutbox, peerSeen } = schema

const LINK_MS = PEER_LIMITS.days * 24 * 60 * 60 * 1000
const TICK_MS = 15_000
/** How long a person waits for the other box. A relay needs some seconds until it knows a new key. */
const PATIENCE_MS = 25_000
/** Only looking loses nothing, so nobody waits long for a box that is off. */
const LOOK_MS = 12_000
/** For news a box may not have heard, before a link of it is judged. */
const NEWS_MS = 4000
const AGAIN_MS = 2000

export interface PeerDeps {
  db: Db
  secrets: Pick<SecretStore, "has" | "reveal" | "set" | "delete">
  people: People
  devices: Pick<DeviceService, "connection" | "sync" | "isKnown">
  activity: Pick<ActivityLog, "record">
  /** The name of this box. */
  boxName: () => string
  /** The app a link opens. */
  appUrl: string
  isGerman: () => boolean
  dial: Dial
  /** agentbox-ui; null when it did not take it. */
  ui: (news: BoxNews) => Promise<unknown>
  /** `section`: of the app's settings, where a tap on it leads. */
  tell: (
    person: string,
    notice: { title: string; text: string; group: string; section: "boxes" },
  ) => void
  /** Whether this box itself is reachable from outside right now; null: not known. */
  isConnected: () => Promise<boolean | null>
  /** Between two tries while a person waits. */
  againMs?: number
  /** How long looking at a link may take. */
  lookMs?: number
}

const changed = () => new Error("This connection has changed. Look again.")

/** Six digits both sides show. `inviting` first. */
export function sixDigits(endpoints: [string, string], keys: [string, string], code: string) {
  const hash = createHash("sha256").update([...endpoints, ...keys, code].join("\n"))
  return String(hash.digest().readUInt32BE(0) % 1_000_000).padStart(6, "0")
}

/** What a side says about its key before it has the other's. */
export const commitTo = (key: string) => createHash("sha256").update(key).digest("hex")

/** Took a link and has not said yet which key it chose. */
type Joining = Pick<PeerJoin, "commit" | "box" | "person"> & { mine: ReturnType<typeof newKey> }

/** The relay another box names: a plain https address, or none. */
function readRelay(relay: Relay | null): Relay | null {
  const url = relay && relayUrl(relay.url)
  if (!relay || !url) return null
  return relay.token && isRelayToken(relay.token) ? { url, token: relay.token } : { url }
}

const LATE = Symbol("late")
/** The result, or `LATE` when it takes longer; the work goes on. */
async function within<T>(ms: number, work: Promise<T>): Promise<T | typeof LATE> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<typeof LATE>((done) => {
    timer = setTimeout(done, ms, LATE)
  })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}

const named = (name: string) => plainLine(name, PEER_LIMITS.name) ?? "Agentbox"

/** What another box says about itself. */
const described = (box: PeerBox, person: string) => ({
  ...{ name: named(box.name), person: named(person) },
  ...{ endpointId: box.endpointId, relayUrl: readRelay(box.relay)?.url ?? null },
})

/** Connecting this box with others, and what they send each other (ADR 0028). */
export class PeerService {
  readonly book: PeerBook
  private readonly courier: Courier
  private timer: ReturnType<typeof setInterval> | null = null
  private wasConnected: boolean | null = null
  /** The connections as agentbox-ui last took them. */
  private sent = ""
  private telling: Promise<void> | null = null
  private tellAgain = false
  /** By connection. Only for the moment between two requests: after a restart the link counts as used. */
  private readonly joining = new Map<string, Joining>()

  constructor(private readonly d: PeerDeps) {
    this.book = new PeerBook(d.db, d.secrets, d.people)
    this.book.onChange = () => void this.tellUi()
    this.courier = new Courier({
      ...{ db: d.db, book: this.book, dial: d.dial },
      self: (row) => this.self(row),
      onForgotten: () => d.devices.sync(),
      onEnded: (id) => this.endedThere(id),
      onResults: () => void this.tellUi(),
    })
  }

  start() {
    void this.tick()
    this.timer = setInterval(() => void this.tick(), TICK_MS)
    this.timer.unref?.()
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
    this.courier.stop()
  }

  /** Says hello after a start and whenever something about this box changed, and tries what was left. */
  async tick() {
    await this.book.prune()
    for (const id of this.joining.keys())
      if (!["invited", "confirm"].includes(this.book.get(id)?.state ?? "")) this.joining.delete(id)
    const active = this.book.shown().filter((row) => row.state === "active")
    if (active.length) {
      const isConnected = await this.d.isConnected()
      // Back on the net: the others may have waited for this box.
      if (isConnected && this.wasConnected === false) this.courier.told.clear()
      this.wasConnected = isConnected
    }
    for (const { id } of active) {
      const self = await this.selfOf(id).catch(() => null)
      const row = this.book.get(id)
      if (!self || row?.state !== "active" || row.tell) continue
      if (this.courier.told.get(id) !== JSON.stringify(self)) this.book.set(id, { tell: "hello" })
    }
    this.courier.goAll()
    await this.tellUi()
  }

  // ---- this box -----------------------------------------------------------------------------

  private async address(): Promise<PeerBox> {
    const { endpointId, relay } = await this.d.devices.connection()
    return { name: named(this.d.boxName()), endpointId, relay }
  }

  private async self(row: Peer): Promise<PeerHello> {
    return {
      ...{ v: PEER_VERSION, box: await this.address() },
      person: named(this.book.contactName(row)),
    }
  }

  private async selfOf(id: string) {
    const row = this.book.get(id)
    return row && this.self(row)
  }

  private notify(row: Peer, what: keyof typeof NOTICES) {
    const contact = this.book.contactOf(row)
    const names = { box: nameOf(row), person: row.person ?? nameOf(row) }
    const isGerman = this.d.isGerman()
    const group = isGerman ? "Verbundene Boxen" : "Connected boxes"
    if (contact)
      this.d.tell(contact.id, { ...NOTICES[what](names, isGerman), group, section: "boxes" })
  }

  private record(who: Person, action: string, row: Peer | null) {
    this.d.activity.record({ kind: "person", id: who.id }, `boxes/${action}`, row && nameOf(row))
  }

  private find(id: string, ...states: Peer["state"][]) {
    const row = this.book.get(id)
    if (!row || row.isGone || !states.includes(row.state)) throw changed()
    return row
  }

  private shown(id: string): Connected {
    const row = this.book.get(id)
    if (!row) throw changed()
    return this.book.show(row)
  }

  // ---- for people: inviting -----------------------------------------------------------------

  /** `withDetails`: for people who may connect boxes. The others see whom they can talk to. */
  list(withDetails: boolean): Connected[] {
    return this.book
      .shown()
      .filter((row) => withDetails || row.state === "active" || row.state === "ended")
      .map((row) => this.book.show(row, withDetails))
  }

  async invite(who: Person): Promise<BoxInvite> {
    // First, so that no link is left behind when the gateway is not there.
    const { endpointId, relay } = await this.d.devices.connection()
    if (this.book.isFull()) throw new BoxRefused("full")
    const id = crypto.randomUUID()
    const expiresAt = new Date(Date.now() + LINK_MS)
    const { code, key } = this.d.db.transaction(() => {
      this.book.add({ id, state: "invited", contact: who.id, invitedBy: who.id })
      return this.book.links.create({ kind: "box", target: id, createdBy: who.id, expiresAt })
    })
    await this.d.devices.sync()
    this.record(who, "invite", null)
    const link = writeBoxLink(this.d.appUrl, { endpointId, code, key, relay })
    return { box: this.shown(id), link }
  }

  async inviteRevoke(who: Person, id: string) {
    this.find(id, "invited")
    this.book.links.end({ target: id }, "revoked")
    this.book.onChange()
    await this.d.devices.sync()
    this.record(who, "inviteRevoke", null)
  }

  async inviteRestore(who: Person, id: string) {
    this.find(id, "invited")
    if (this.book.isFull()) throw new BoxRefused("full")
    this.book.links.restore(id)
    this.book.onChange()
    await this.d.devices.sync()
    this.record(who, "inviteRestore", null)
    return this.shown(id)
  }

  // ---- for people: taking a link ------------------------------------------------------------

  private async readLink(text: string): Promise<BoxLinkParts> {
    const parts = readBoxLink(text)
    if (!parts || (parts.relay && !readRelay(parts.relay))) throw new BoxRefused("unknown")
    const { endpointId } = await this.d.devices.connection()
    if (parts.endpointId === endpointId) throw new BoxRefused("own")
    const known = this.book.liveAt(parts.endpointId)
    // Perhaps it was ended over there and this box has not heard of it.
    if (known?.state === "active") {
      if (!known.tell) this.book.set(known.id, { tell: "hello" })
      await within(NEWS_MS, this.courier.go(known.id))
    }
    if (this.book.liveAt(parts.endpointId)) throw new BoxRefused("connected")
    // And that box may not have heard that it was ended here.
    const old = this.book.all().filter((r) => r.endpointId === parts.endpointId && r.tell === "end")
    await within(NEWS_MS, Promise.all(old.map(({ id }) => this.courier.go(id))))
    return { ...parts, relay: readRelay(parts.relay) }
  }

  /** Asks with the one-time key of a link, for as long as a person would wait. */
  private async ask(link: BoxLinkParts, path: string, body: unknown) {
    const until = Date.now() + PATIENCE_MS
    const again = this.d.againMs ?? AGAIN_MS
    for (;;) {
      let line: Line | null = null
      try {
        line = await this.d.dial(link)
        const answer = await line.post(`/api/peer/${path}`, body)
        const { status } = answer
        const reason = (answer.body as { reason?: unknown } | null)?.reason
        if (status === 200) return answer.body
        if (isBoxRefusal(reason)) throw new BoxRefused(reason)
        if (status === 404) throw new BoxRefused("outdated")
        if (status === 400) throw new BoxRefused("unknown")
      } catch (err) {
        if (err instanceof BoxRefused) throw err
      } finally {
        line?.close()
      }
      if (Date.now() + again >= until) throw new BoxRefused("offline")
      await Bun.sleep(again)
    }
  }

  async look(link: string): Promise<BoxOffer> {
    const parts = await this.readLink(link)
    const asked = this.ask(parts, "look", { v: PEER_VERSION, code: parts.code })
    const answer = await within(this.d.lookMs ?? LOOK_MS, asked)
    if (answer === LATE) throw new BoxRefused("offline")
    const offer = PeerLookAnswer.safeParse(answer).data
    if (!offer) throw new BoxRefused("outdated")
    const { name, person, expiresAt } = offer
    return { name: named(name), person: named(person), expiresAt }
  }

  async accept(who: Person, { link, relation }: z.infer<typeof BoxAccept>): Promise<Connected> {
    const parts = await this.readLink(link)
    if (this.book.isFull()) throw new BoxRefused("full")
    const id = crypto.randomUUID()
    const mine = await this.book.ownKey(id)
    const box = await this.address()
    const person = named(who.name)
    const common = {
      ...{ id, endpointId: parts.endpointId, relayUrl: parts.relay?.url ?? null },
      ...{ contact: who.id, invitedBy: who.id },
    }
    await this.book.setRelayToken(id, parts.relay)
    try {
      const { code } = parts
      const commit = commitTo(mine.irohId)
      const body: PeerJoin = { v: PEER_VERSION, code, box, person, commit }
      const theirs = PeerJoined.safeParse(await this.ask(parts, "join", body)).data
      // Only who is at the address of the link can be the one who made it.
      if (theirs?.box.endpointId !== parts.endpointId || this.d.devices.isKnown(theirs.key))
        throw new BoxRefused("outdated")
      const key: PeerReveal = { v: PEER_VERSION, code, key: mine.irohId }
      await this.ask(parts, "reveal", key)
      this.book.add({
        ...{ ...common, state: "waiting", inKey: theirs.key, relation: relation ?? "team" },
        ...{ name: named(theirs.box.name), person: named(theirs.person) },
        code: sixDigits([parts.endpointId, box.endpointId], [theirs.key, mine.irohId], code),
        seenAt: new Date(),
      })
    } catch (err) {
      // The link may be used and only the answer lost: that box then hears that nothing came of it.
      const isOpen = !(err instanceof BoxRefused) || ["offline", "outdated"].includes(err.reason)
      if (isOpen) {
        this.book.add({ ...common, state: "ended", tell: "end", isGone: true, endedAt: new Date() })
        void this.courier.go(id)
      } else await this.book.forget({ id, isGone: true })
      throw err
    }
    this.book.noteReach(id, { online: true })
    this.courier.told.set(id, JSON.stringify({ v: PEER_VERSION, box, person }))
    await this.d.devices.sync()
    const row = this.book.get(id)
    this.record(who, "accept", row)
    return this.shown(id)
  }

  // ---- for people: afterwards ---------------------------------------------------------------

  async confirm(who: Person, id: string) {
    const row = this.find(id, "confirm")
    if (!row.code) throw changed()
    this.book.set(id, { state: "active", code: null, tell: "ready" })
    void this.courier.go(id)
    this.record(who, "confirm", row)
    return this.shown(id)
  }

  /** Nothing stays, on both sides. */
  async reject(who: Person, id: string) {
    const row = this.find(id, "confirm", "waiting")
    this.book.end(id, { tell: true, isGone: true })
    void this.courier.go(id)
    this.record(who, "reject", row)
  }

  update({ id, label, contact, relation }: z.infer<typeof BoxChanges>) {
    this.find(id, "confirm", "waiting", "active")
    if (contact && !this.d.people.inside(contact))
      throw new Error("This person is not in the team.")
    this.book.set(id, {
      ...(label !== undefined && { label: label && plainLine(label, PEER_LIMITS.name) }),
      ...(contact && { contact }),
      ...(relation && { relation }),
    })
    // The other box shows who is in charge here.
    if (contact) void this.tick()
    return this.shown(id)
  }

  /** Counts at once here; the other box may only ask until it has heard of it. */
  async end(who: Person, id: string) {
    const row = this.find(id, "active")
    this.book.end(id, { tell: true })
    void this.courier.go(id)
    this.record(who, "end", row)
    return this.shown(id)
  }

  private async endedThere(id: string) {
    const row = this.book.get(id)
    if (!row) return
    const wasActive = row.state === "active"
    if (row.state !== "ended") {
      this.notify(row, wasActive ? "ended" : "notConfirmed")
      this.book.end(id, { tell: false, isGone: !wasActive })
    }
    const ended = this.book.get(id)
    if (ended) await this.book.forget(ended)
    this.courier.hangUp(id)
    await this.d.devices.sync()
  }

  // ---- from the other box -------------------------------------------------------------------

  /** Who is behind a link. */
  lookedAt(code: string) {
    const row = this.invited(code)
    const link = this.book.links.of(row.id)
    return {
      ...{ v: PEER_VERSION, name: named(this.d.boxName()) },
      person: named(this.book.contactName(row)),
      expiresAt: (link?.expiresAt ?? new Date()).toISOString(),
    }
  }

  private invited(code: string) {
    try {
      const { target } = this.book.links.find(code, true)
      const row = this.book.get(target)
      if (row?.state !== "invited") throw new BoxRefused("unknown")
      return row
    } catch (err) {
      if (!(err instanceof LinkRefused)) throw err
      throw new BoxRefused(err.reason === "renewed" ? "revoked" : err.reason)
    }
  }

  /**
   * The other box takes the link, and hears our key. The same request again gets the same answer: the first may be
   * lost. Nothing it said counts a second time, because it knows our key by then.
   */
  async joined({ code, box, person, commit }: PeerJoin): Promise<PeerJoined> {
    const own = await this.address()
    if (box.endpointId === own.endpointId) throw new BoxRefused("own")
    const before = this.book.links.any(code)?.target ?? ""
    const isAgain = this.joining.get(before)?.commit === commit
    // From here on nothing waits, so a link is only ever used once.
    const row = (isAgain && this.book.get(before)) || this.take(code, { box, person, commit })
    const { mine } = this.joining.get(row.id) as Joining
    return {
      v: PEER_VERSION,
      box: own,
      person: named(this.book.contactName(row)),
      key: mine.irohId,
    }
  }

  private take(code: string, given: Omit<Joining, "mine">) {
    const row = this.invited(code)
    if (this.book.liveAt(given.box.endpointId)) throw new BoxRefused("connected")
    this.book.links.end({ target: row.id }, "used")
    this.joining.set(row.id, { ...given, mine: newKey() })
    this.book.onChange()
    return row
  }

  /** The other box says which key it chose. Now there are six digits to compare. */
  async revealed({ code, key }: PeerReveal) {
    const id = this.book.links.any(code)?.target ?? ""
    const row = this.book.get(id)
    if (row?.inKey === key) return { ok: true }
    const joining = this.joining.get(id)
    if (!joining || joining.commit !== commitTo(key)) throw new BoxRefused("unknown")
    // A key can only ever be one thing here.
    if (row?.state !== "invited" || this.d.devices.isKnown(key)) throw new BoxRefused("unknown")
    const { box, person, mine } = joining
    if (this.book.liveAt(box.endpointId)) throw new BoxRefused("connected")
    const own = await this.address()
    await this.book.setRelayToken(id, readRelay(box.relay))
    await this.book.keepKey(id, mine.key)
    // The same request may have come in twice.
    if (this.book.get(id)?.state !== "invited") return { ok: true }
    this.book.set(id, {
      ...{ ...described(box, person), state: "confirm", inKey: key, seenAt: new Date() },
      code: sixDigits([own.endpointId, box.endpointId], [mine.irohId, key], code),
    })
    this.book.noteReach(id, { online: true })
    const taken = this.book.get(id) as Peer
    this.courier.told.set(id, JSON.stringify(await this.self(taken)))
    await this.d.devices.sync()
    this.notify(taken, "joined")
    return { ok: true }
  }

  /** Somebody over there compared the code. */
  readied(row: Peer) {
    if (row.state === "waiting") {
      this.book.set(row.id, { state: "active", code: null })
      this.notify(row, "connected")
    }
    this.courier.heard({ ...row, state: "active" })
  }

  async greeted(row: Peer, { box, person }: PeerHello) {
    const relay = readRelay(box.relay)
    const before = JSON.stringify(this.book.target(row))
    await this.book.setRelayToken(row.id, relay)
    this.book.set(row.id, described(box, person))
    const now = this.book.get(row.id)
    if (now && JSON.stringify(this.book.target(now)) !== before) this.courier.hangUp(row.id)
    this.courier.heard(row)
  }

  /** It asked something, but the connection has ended here. */
  toldOfEnd({ id }: Peer) {
    this.courier.heardOfEnd(id)
  }

  leftBy(row: Peer) {
    return this.endedThere(row.id)
  }

  /** Hands messages to agentbox-ui. One without a result comes again. */
  async received(row: Peer, given: unknown[]): Promise<MessageResult[]> {
    this.courier.heard(row)
    const results: MessageResult[] = []
    const fresh = new Map<string, { message: PeerMessage; hash: string }>()
    for (const value of given) {
      const message = readPeerMessage(value)
      if (!message) {
        const id = (value as { id?: unknown } | null)?.id
        if (typeof id === "string" && id.length <= 100)
          results.push({ id, result: "refused", reason: "invalid" })
        continue
      }
      const { id } = message
      const hash = createHash("sha256").update(JSON.stringify(message)).digest("hex")
      const seen = this.seen(row.id, id)
      const known = seen?.hash ?? fresh.get(id)?.hash
      if (known && known !== hash) results.push({ id, result: "refused", reason: "changed" })
      else if (seen) results.push(seen.result)
      else fresh.set(id, { message, hash })
    }
    if (!fresh.size) return results
    const messages = [...fresh.values()].map(({ message }) => message)
    const answered = readResults(await this.d.ui({ connection: row.id, messages }), messages)
    // Ended in the meantime: then nothing of it is kept.
    if (this.book.get(row.id)?.state !== "active") return []
    for (const result of answered) {
      const refused = result.result === "refused" ? result.reason : null
      const { hash } = fresh.get(result.id) as { hash: string }
      this.d.db
        .insert(peerSeen)
        .values({ ...{ peer: row.id, id: result.id, hash, refused }, at: new Date() })
        .onConflictDoNothing()
        .run()
    }
    return [...results, ...answered]
  }

  private seen(peer: string, id: string) {
    const row = this.d.db
      .select()
      .from(peerSeen)
      .where(and(eq(peerSeen.peer, peer), eq(peerSeen.id, id)))
      .get()
    if (!row) return null
    const reason = row.refused as Extract<MessageResult, { result: "refused" }>["reason"] | null
    const result: MessageResult = reason
      ? { id, result: "refused", reason }
      : { id, result: "known" }
    return { hash: row.hash, result }
  }

  // ---- agentbox-ui --------------------------------------------------------------------------

  /** Puts a message into the outbox. False: this connection is not active. */
  send(connection: string, message: PeerMessage) {
    const row = this.book.get(connection)
    if (row?.state !== "active") return false
    this.d.db
      .insert(peerOutbox)
      .values({ peer: row.id, id: message.id, body: message, createdAt: new Date() })
      .onConflictDoNothing()
      .run()
    void this.courier.go(row.id)
    return true
  }

  linked(): LinkedBox[] {
    return this.book.shown().map((row) => this.book.linked(row))
  }

  /** What agentbox-ui does not know yet. What it does not take comes again with the next tick. */
  private tellUi(): Promise<void> {
    this.tellAgain = true
    this.telling ??= this.tellAll().finally(() => {
      this.telling = null
      if (this.tellAgain) void this.tellUi()
    })
    return this.telling
  }

  private async tellAll() {
    // Several changes in a row are told once.
    await Bun.sleep(0)
    this.tellAgain = false
    const connections = this.linked()
    // Every message changes when a box was last seen, and nobody has to hear of that alone.
    const state = JSON.stringify(connections.map((c) => ({ ...c, seenAt: null })))
    if (state !== this.sent && (await this.d.ui({ connections })) !== null) this.sent = state
    await this.tellResults()
  }

  private async tellResults() {
    const rows = this.d.db
      .select()
      .from(peerOutbox)
      .where(isNotNull(peerOutbox.result))
      .orderBy(asc(peerOutbox.seq))
      .all()
    for (const [connection, list] of Map.groupBy(rows, (row) => row.peer)) {
      const results = list.map((row) => row.result as MessageResult)
      if ((await this.d.ui({ connection, results })) === null) return
      const done = list.map((row) => row.seq)
      this.d.db.delete(peerOutbox).where(inArray(peerOutbox.seq, done)).run()
    }
  }
}
