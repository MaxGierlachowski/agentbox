import {
  type BoxState,
  type Connected,
  type LinkedBox,
  MAX_BOXES,
  PEER_LIMITS,
  type PersonRef,
  type Relay,
} from "@workspace/contract"
import type { Db } from "@workspace/infra/db"
import { schema } from "@workspace/infra/db"
import type { SecretStore } from "@workspace/infra/secrets"
import { eq, lt } from "drizzle-orm"
import { irohIdOf, JoinLinks, newKey } from "../members/links"
import type { People } from "../members/people"

const { peers, peerOutbox, peerSeen } = schema
export type Peer = typeof peers.$inferSelect
type Reach = { online: boolean | null; outdated: boolean }
type Secrets = Pick<SecretStore, "has" | "reveal" | "set" | "delete">

const ORDER: BoxState[] = ["invited", "confirm", "waiting", "active", "ended"]
const DAY_MS = 24 * 60 * 60 * 1000
const keyRef = (id: string) => `peers.${id}.key`
const relayRef = (id: string) => `peers.${id}.relay`
export const nameOf = (row: Peer) => row.label ?? row.name

/** The other boxes as this one knows them (ADR 0028). */
export class PeerBook {
  readonly links: JoinLinks
  /** Only since the start of this process: every start asks again. */
  private readonly reached = new Map<string, Reach>()
  /** Something people or agentbox-ui see has changed. */
  onChange = () => {}

  constructor(
    private readonly db: Db,
    private readonly secrets: Secrets,
    private readonly people: People,
  ) {
    this.links = new JoinLinks(db)
  }

  // ---- finding ------------------------------------------------------------------------------

  get(id: string): Peer | null {
    return this.db.select().from(peers).where(eq(peers.id, id)).get() ?? null
  }

  byKey(irohId: string): Peer | null {
    return this.db.select().from(peers).where(eq(peers.inKey, irohId)).get() ?? null
  }

  all(): Peer[] {
    return this.db.select().from(peers).all()
  }

  /** The open link of a connection nobody took yet. */
  private openLink(row: Peer) {
    const link = this.links.of(row.id)
    return link && !link.ended && link.expiresAt > new Date() ? link : null
  }

  /** What people see: open links and connections, also ended ones. */
  shown() {
    return this.all()
      .filter((row) => !row.isGone && (row.state !== "invited" || this.openLink(row)))
      .sort(
        (a, b) =>
          ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || nameOf(a).localeCompare(nameOf(b)),
      )
  }

  /** The connection with the box at this address, unless it has ended. */
  liveAt(endpointId: string) {
    return this.shown().find((row) => row.endpointId === endpointId && row.state !== "ended")
  }

  isFull() {
    return this.shown().filter((row) => row.state !== "ended").length >= MAX_BOXES
  }

  // ---- showing ------------------------------------------------------------------------------

  /** Who is in charge here; suspended or gone: the owner. */
  contactOf(row: Peer) {
    return this.people.inside(row.contact) ?? this.people.owner()
  }

  contactName(row: Peer) {
    const contact = this.contactOf(row)
    return contact ? this.people.nameOf(contact) : "Agentbox"
  }

  private ref(id: string | undefined): PersonRef | null {
    const row = id ? this.people.get(id) : null
    return row && { id: row.id, name: this.people.nameOf(row) }
  }

  private reach({ id, state }: Peer): Reach {
    const known = this.reached.get(id) ?? { online: null, outdated: false }
    return state === "ended" ? { online: null, outdated: false } : known
  }

  show(row: Peer, withDetails = true): Connected {
    const { id, state } = row
    const day = (date: Date | null | undefined) => date?.toISOString() ?? null
    return {
      ...{ id, state, name: nameOf(row), ...this.reach(row) },
      details: !withDetails
        ? null
        : {
            ...{ ownName: row.name, label: row.label, relation: row.relation },
            ...{ person: row.person, code: row.code },
            contact: this.ref(this.contactOf(row)?.id),
            invitedBy: this.ref(row.invitedBy),
            seenAt: day(row.seenAt),
            createdAt: row.createdAt.toISOString(),
            expiresAt: state === "invited" ? day(this.links.of(id)?.expiresAt) : null,
            endedAt: day(row.endedAt),
          },
    }
  }

  /** As agentbox-ui hears about it. */
  linked(row: Peer): LinkedBox {
    const { id, state, person, seenAt } = row
    return {
      ...{ id, state, person, name: nameOf(row), ...this.reach(row) },
      contact: this.contactOf(row)?.id ?? null,
      seenAt: seenAt?.toISOString() ?? null,
    }
  }

  // ---- keys ---------------------------------------------------------------------------------

  /** The key this box calls the other one with, made once and for this connection only. */
  async ownKey(id: string) {
    const ref = keyRef(id)
    const key = this.secrets.has(ref) ? this.secrets.reveal(ref) : newKey().key
    if (!this.secrets.has(ref)) await this.secrets.set(ref, key)
    return { key, irohId: irohIdOf(key) as string }
  }

  /** A key that was made before the connection was there. */
  keepKey(id: string, key: string) {
    return this.secrets.set(keyRef(id), key)
  }

  /** Where the other box is; null when that or our key for it is not known. */
  target({ id, endpointId, relayUrl }: Peer) {
    if (!endpointId || !this.secrets.has(keyRef(id))) return null
    const token = this.secrets.has(relayRef(id)) ? this.secrets.reveal(relayRef(id)) : undefined
    const relay = relayUrl ? { url: relayUrl, ...(token && { token }) } : null
    return { endpointId, relay, key: this.secrets.reveal(keyRef(id)) }
  }

  /** An address can hold the access key of a relay, which belongs to the secrets. */
  async setRelayToken(id: string, relay: Relay | null) {
    if (relay?.token) await this.secrets.set(relayRef(id), relay.token, "token")
    else await this.secrets.delete(relayRef(id))
  }

  // ---- changing -----------------------------------------------------------------------------

  add(row: Pick<Peer, "id" | "state" | "contact" | "invitedBy"> & Partial<Peer>) {
    const added = this.db
      .insert(peers)
      .values({ createdAt: new Date(), ...row })
      .returning()
      .get()
    this.onChange()
    return added
  }

  set(id: string, changes: Partial<Peer>) {
    this.db.update(peers).set(changes).where(eq(peers.id, id)).run()
    this.onChange()
  }

  noteReach(id: string, reach: Partial<Reach>) {
    const before = this.reached.get(id) ?? { online: null, outdated: false }
    this.reached.set(id, { ...before, ...reach })
    const isNew = Object.entries(reach).some(([key, value]) => before[key as keyof Reach] !== value)
    if (isNew) this.onChange()
  }

  /** `isGone`: it was never connected, so nothing of it stays to see. */
  end(id: string, { tell, isGone = false }: { tell: boolean; isGone?: boolean }) {
    const ended = { state: "ended" as const, endedAt: new Date(), code: null, isGone }
    this.db.delete(peerOutbox).where(eq(peerOutbox.peer, id)).run()
    this.set(id, { ...ended, tell: tell ? "end" : null })
  }

  /** The other box knows of the end, or will never hear of it: the keys go. */
  async forget({ id, isGone }: Pick<Peer, "id" | "isGone">) {
    if (isGone) this.db.delete(peers).where(eq(peers.id, id)).run()
    else this.db.update(peers).set({ tell: null, inKey: null }).where(eq(peers.id, id)).run()
    this.db.delete(peerSeen).where(eq(peerSeen.peer, id)).run()
    this.reached.delete(id)
    this.onChange()
    await this.secrets.delete(keyRef(id))
    await this.secrets.delete(relayRef(id))
  }

  /** Gives up what no longer matters. A link that ran out keeps saying so by itself. */
  async prune(now = Date.now()) {
    const old = new Date(now - PEER_LIMITS.days * DAY_MS)
    this.db.delete(peerOutbox).where(lt(peerOutbox.createdAt, old)).run()
    // Longer than anybody sends a message again.
    this.db
      .delete(peerSeen)
      .where(lt(peerSeen.at, new Date(now - 2 * PEER_LIMITS.days * DAY_MS)))
      .run()
    for (const row of this.all()) {
      const link = row.state === "invited" ? this.links.of(row.id) : null
      if (row.state === "invited" && !(link && link.expiresAt.getTime() > now)) {
        this.db.delete(peers).where(eq(peers.id, row.id)).run()
        this.onChange()
      }
      if (row.tell === "end" && row.endedAt && row.endedAt < old) await this.forget(row)
    }
  }
}
