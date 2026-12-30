import { existsSync, readFileSync } from "node:fs"
import { mkdir } from "node:fs/promises"
import { dirname } from "node:path"
import {
  type BoxConnection,
  type Device,
  MAX_BOXES,
  type PairingWindow,
  type PersonRef,
  type Relay,
} from "@workspace/contract"
import type { Db } from "@workspace/infra/db"
import { schema } from "@workspace/infra/db"
import { writeFileAtomic } from "@workspace/infra/fs"
import { and, desc, eq, gt, isNotNull, isNull, ne, or } from "drizzle-orm"
import { hashToken } from "../auth/auth"
import { cloudMode } from "../cloud/config"
import { type Config, paths } from "../config"
import { Kv } from "../kv"
import { log } from "../log"
import { newKey } from "../members/links"
import type { People } from "../members/people"

export const PAIR_TTL_MS = 10 * 60 * 1000
// No 0/O/1/I/L: codes are read off a screen and typed on a phone.
const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"

export function pairingCode(length = 8) {
  const out: string[] = []
  const buf = new Uint8Array(1)
  const limit = 256 - (256 % CODE_ALPHABET.length)
  while (out.length < length) {
    crypto.getRandomValues(buf)
    const n = buf[0] as number
    if (n < limit) out.push(CODE_ALPHABET[n % CODE_ALPHABET.length] as string)
  }
  return out.join("")
}

const normalizeCode = (code: string) => code.toUpperCase().replace(/[^0-9A-Z]/g, "")

/**
 * The gateway's access file (IROH_CONFIG_FILE), re-read on SIGHUP. A systemd path unit reloads
 * agentbox-iroh whenever this file changes, so the service user never signals the gateway.
 *
 * - no devices, no window: nothing is reachable
 * - window open: everyone may connect; agentbox and Caddy only let unknown ids reach pairing
 * - otherwise: only known endpoint ids: paired devices, and the one-time keys of open links
 */
export function renderAccess(irohIds: string[], windowOpen: boolean) {
  const lines = ["# Rendered by agentbox. Do not edit.", "BACKEND_URL=http://127.0.0.1:8081"]
  if (windowOpen) {
    lines.push("IROH_ALLOW_CLIENTS=", "IROH_ALLOW_PATHS=/")
  } else if (irohIds.length === 0) {
    lines.push("IROH_ALLOW_CLIENTS=", "IROH_ALLOW_PATHS=/__closed__")
  } else {
    lines.push(`IROH_ALLOW_CLIENTS=${irohIds.join(",")}`, "IROH_ALLOW_PATHS=/")
  }
  return `${lines.join("\n")}\n`
}

/** The iroh id belongs to somebody else in the team. An id is no secret, so nobody loses a device by it. */
export class OthersDevice extends Error {}

export type KeyKind = "invite" | "service" | "box" | "boxInvite"

type NewDevice = Pick<Device, "irohId" | "name" | "kind">

/** The key of the sign-in service; the box keeps only its id. */
const SERVICE_KEY = "signin.key"
/** A link for another box may still ask why it does not work, this long after it ran out. */
const ANSWER_MS = 7 * 24 * 60 * 60 * 1000
type SavedKey = { irohId: string; createdAt: string }

export class DeviceService {
  private timer: ReturnType<typeof setTimeout> | null = null
  private syncing = Promise.resolve()
  /** Who may connect, as last rendered for the gateway. */
  access: { devices: string[]; pairingUntil: Date | null } = { devices: [], pairingUntil: null }
  private readonly kv: Kv

  constructor(
    private readonly db: Db,
    private readonly config: Config,
    private readonly people: People,
    /** The relay for new links; null: the public ones. */
    private readonly relay: () => Relay | null = () => null,
    /** `access` changed. */
    private readonly onAccess: () => void = () => {},
  ) {
    this.kv = new Kv(db)
  }

  private ref(userId: string): PersonRef | null {
    const row = this.people.get(userId)
    return row && { id: row.id, name: this.people.nameOf(row) }
  }

  get(id: string) {
    const row = this.db
      .select()
      .from(schema.devices)
      .where(
        and(
          eq(schema.devices.id, id),
          isNull(schema.devices.revokedAt),
          ne(schema.devices.kind, "edge"),
        ),
      )
      .get()
    return row ?? null
  }

  /** Of one person, or all. */
  list(person?: string): Device[] {
    return this.db
      .select()
      .from(schema.devices)
      .where(
        and(
          isNull(schema.devices.revokedAt),
          person ? eq(schema.devices.userId, person) : undefined,
        ),
      )
      .all()
      .filter((d) => d.kind !== "edge")
      .map((d) => ({
        id: d.id,
        name: d.name,
        kind: d.kind as Device["kind"],
        irohId: d.irohId,
        createdAt: d.createdAt.toISOString(),
        lastSeenAt: d.lastSeenAt?.toISOString() ?? null,
        person: this.ref(d.userId),
        confirmed: d.confirmedAt !== null,
      }))
  }

  /** The gateway's endpoint id from its admin API (stable: derived from its persistent key). */
  async endpointId(): Promise<string | null> {
    const file = paths(this.config).irohEndpointId
    try {
      const res = await fetch("http://127.0.0.1:8090/status", { signal: AbortSignal.timeout(2000) })
      const id = ((await res.json()) as { endpoint_id?: string }).endpoint_id
      if (id) {
        if (!existsSync(file) || readFileSync(file, "utf8").trim() !== id)
          await writeFileAtomic(file, `${id}\n`, 0o600)
        return id
      }
    } catch {
      // Gateway down: fall back to the last known id.
    }
    if (!existsSync(file)) return null
    return readFileSync(file, "utf8").trim() || null
  }

  /** How a device reaches the box. */
  async connection(): Promise<Omit<BoxConnection, "name">> {
    const endpointId = await this.endpointId()
    if (!endpointId)
      throw new Error("The iroh gateway is not online yet. Check `systemctl status agentbox-iroh`.")
    return { endpointId, base: "/hermes", relay: this.relay() }
  }

  /** A link that opens the app and connects it with this box. The part behind # never reaches a web server. */
  async appLink(what: Record<string, string>) {
    const { endpointId, base, relay } = await this.connection()
    const fragment = new URLSearchParams({
      ...{ iroh: endpointId, ...what, base },
      ...(relay && { relay: relay.url }),
      ...(relay?.token && { rt: relay.token }),
    })
    return { endpointId, relay, link: `${this.config.pwaUrl.replace(/\/$/, "")}/#${fragment}` }
  }

  /** The device will belong to `person`, who shows the code. */
  async pairStart(
    kind: "phone" | "laptop" | "other",
    { id, name }: PersonRef,
  ): Promise<PairingWindow> {
    const code = pairingCode()
    const { endpointId, relay, link } = await this.appLink({ pair: code })
    const expiresAt = new Date(Date.now() + PAIR_TTL_MS)
    this.db
      .insert(schema.pairings)
      .values({
        id: crypto.randomUUID(),
        codeHash: hashToken(code),
        kind,
        userId: id,
        expiresAt,
      })
      .run()
    await this.sync()
    return {
      endpointId,
      code,
      expiresAt: expiresAt.toISOString(),
      pwaLink: link,
      connectCommand: [
        relay?.token && `AGENTBOX_RELAY_TOKEN=${relay.token}`,
        `agentbox connect ${endpointId} --code ${code}`,
        relay && `--relay ${relay.url}`,
      ]
        .filter(Boolean)
        .join(" "),
      person: { id, name },
    }
  }

  /** The pinned edge of a hosted box; null when self-hosted or without an edge. */
  private edgeId() {
    const { cloud } = this.config
    if (!cloudMode(cloud) || !cloud.edge.publicKey) return null
    return /^[0-9a-f]{64}$/.test(cloud.edge.endpointId) ? cloud.edge.endpointId : null
  }

  /**
   * Lets the edge from cloud.toml connect, and only that one (ADR 0016). Being listed is not a
   * login: `Auth.resolve` also wants a signed identity on every request of an edge device.
   */
  async trustEdge() {
    const irohId = this.edgeId()
    const owner = this.db.select().from(schema.users).where(eq(schema.users.role, "owner")).get()
    this.db.transaction((tx) => {
      const others = irohId ? ne(schema.devices.irohId, irohId) : undefined
      tx.delete(schema.devices)
        .where(and(eq(schema.devices.kind, "edge"), others))
        .run()
      if (!irohId || !owner) return
      const edge = {
        userId: owner.id,
        name: "Agentbox Cloud",
        kind: "edge" as const,
        revokedAt: null,
      }
      tx.insert(schema.devices)
        .values({ id: crypto.randomUUID(), irohId, createdAt: new Date(), ...edge })
        .onConflictDoUpdate({ target: schema.devices.irohId, set: edge })
        .run()
    })
    await this.sync()
  }

  trustsEdge() {
    const irohId = this.edgeId()
    if (!irohId) return false
    const row = this.db
      .select({ kind: schema.devices.kind })
      .from(schema.devices)
      .where(eq(schema.devices.irohId, irohId))
      .get()
    return row?.kind === "edge"
  }

  /** Completes pairing for the iroh client that presented a valid code. */
  async redeem(code: string, irohId: string, name?: string) {
    // Pairing through the edge would turn it into a device that needs no signed identity.
    if (irohId === this.edgeId()) return null
    const now = new Date()
    const window = this.db
      .update(schema.pairings)
      .set({ usedAt: now })
      .where(
        and(
          eq(schema.pairings.codeHash, hashToken(normalizeCode(code))),
          isNull(schema.pairings.usedAt),
          gt(schema.pairings.expiresAt, now),
        ),
      )
      .returning()
      .get()
    const person = window && this.people.inside(window.userId)
    if (!person) return null
    const { kind } = window
    const label = name?.trim() || (kind === "laptop" ? "Laptop" : "Phone")
    // The device itself is asking, so it may change hands.
    const id = this.put(person.id, { irohId, name: label, kind })
    await this.sync()
    return { id, name: label, person: { id: person.id, name: this.people.nameOf(person) } }
  }

  /**
   * Lets a device in for somebody who signed in, without a pairing window. It only names its id, so it cannot
   * take over one that belongs to somebody else, unless it is itself connected (`isItself`).
   */
  async add(userId: string, device: NewDevice, isItself = false) {
    const id = this.db.transaction(() => {
      this.checkFree(isItself ? this.ownerOf(device.irohId) : userId, device.irohId)
      return this.put(userId, device)
    })
    await this.sync()
    return id
  }

  /** Whose device this is right now. */
  ownerOf(irohId: string) {
    const { devices } = schema
    const known = this.db.select().from(devices).where(eq(devices.irohId, irohId)).get()
    return (known && !known.revokedAt && this.people.get(known.userId)?.id) || null
  }

  checkFree(userId: string | null, irohId: string) {
    const owner = this.ownerOf(irohId)
    if (irohId === this.edgeId() || this.keyOf(irohId) || (owner && owner !== userId))
      throw new OthersDevice("This device already belongs to somebody else on this Agentbox.")
  }

  private put(userId: string, { irohId, name, kind }: NewDevice) {
    const now = new Date()
    const given = { userId, name, kind, lastSeenAt: now, confirmedAt: now, revokedAt: null }
    const { id } = this.db
      .insert(schema.devices)
      .values({ id: crypto.randomUUID(), irohId, createdAt: now, ...given })
      .onConflictDoUpdate({ target: schema.devices.irohId, set: given })
      .returning()
      .get()
    log.info({ device: id }, "device paired")
    return id
  }

  rename(id: string, name: string) {
    const row = this.db
      .update(schema.devices)
      .set({ name })
      .where(
        and(
          eq(schema.devices.id, id),
          isNull(schema.devices.revokedAt),
          ne(schema.devices.kind, "edge"),
        ),
      )
      .returning()
      .get()
    return Boolean(row)
  }

  /** "Yes, that is me." */
  confirm(id: string) {
    this.db
      .update(schema.devices)
      .set({ confirmedAt: new Date() })
      .where(eq(schema.devices.id, id))
      .run()
  }

  // ---- keys that are no device --------------------------------------------------------------

  serviceKey() {
    return this.kv.get<SavedKey>(SERVICE_KEY)
  }

  /** The only time the key exists outside the service. Replaces the one before. */
  async makeServiceKey() {
    const { key, irohId } = newKey()
    this.kv.set<SavedKey>(SERVICE_KEY, { irohId, createdAt: new Date().toISOString() })
    await this.sync()
    return key
  }

  async removeServiceKey() {
    this.kv.delete(SERVICE_KEY)
    await this.sync()
  }

  private openLinks(now = new Date()) {
    const { joinLinks } = schema
    return this.db
      .select()
      .from(joinLinks)
      .where(
        and(
          isNull(joinLinks.ended),
          gt(joinLinks.expiresAt, now),
          // Those are in `boxKeys`.
          ne(joinLinks.kind, "box"),
        ),
      )
      .all()
  }

  /** The keys of connected boxes, and those in links for one. None while connecting is switched off. */
  private boxKeys(now = new Date()) {
    if (!this.config.boxes) return { connected: [], links: [] }
    const { peers, joinLinks } = schema
    // An ended one may call until it has heard of it.
    const isLetIn = or(ne(peers.state, "ended"), eq(peers.tell, "end"))
    const rows = this.db
      .select()
      .from(peers)
      .where(and(isNotNull(peers.inKey), isLetIn))
      .all()
    const links = this.db
      .select()
      .from(joinLinks)
      .where(
        and(
          eq(joinLinks.kind, "box"),
          gt(joinLinks.expiresAt, new Date(now.getTime() - ANSWER_MS)),
        ),
      )
      .orderBy(desc(joinLinks.expiresAt))
      .limit(MAX_BOXES)
      .all()
    return {
      connected: rows.map((row) => row.inKey as string),
      links: links.map(({ irohId, expiresAt }) => ({
        irohId,
        until: expiresAt.getTime() + ANSWER_MS,
      })),
    }
  }

  /** Each kind of key opens a few ways only, see `KEY_PATHS`. */
  keyOf(irohId: string): KeyKind | null {
    if (irohId === this.serviceKey()?.irohId) return "service"
    if (this.openLinks().some((link) => link.irohId === irohId)) return "invite"
    const { connected, links } = this.boxKeys()
    if (connected.includes(irohId)) return "box"
    return links.some((link) => link.irohId === irohId) ? "boxInvite" : null
  }

  /** Whether this id already opens something here. */
  isKnown(irohId: string) {
    return irohId === this.edgeId() || (this.keyOf(irohId) ?? this.ownerOf(irohId)) !== null
  }

  async revoke(id: string) {
    const row = this.db
      .update(schema.devices)
      .set({ revokedAt: new Date() })
      .where(and(eq(schema.devices.id, id), isNull(schema.devices.revokedAt)))
      .returning()
      .get()
    await this.sync()
    return Boolean(row)
  }

  /**
   * Who the gateway lets in: devices of people who may use the box, the one-time keys of open links, connected
   * boxes and the key of the sign-in service. A device of somebody suspended stays paired, but outside.
   */
  allowedIds(now = new Date()) {
    const { devices } = schema
    const paired = this.db.select().from(devices).where(isNull(devices.revokedAt)).all()
    const open = this.openLinks(now)
    const service = this.serviceKey()
    const inside = paired.filter((d) => d.kind === "edge" || this.people.inside(d.userId))
    const boxes = this.boxKeys(now)
    const known = [...inside, ...open, ...(service ? [service] : []), ...boxes.links]
    return {
      ids: [...known.map((d) => d.irohId), ...boxes.connected],
      /** When each link runs out. */
      until: [...open.map((l) => l.expiresAt.getTime()), ...boxes.links.map((l) => l.until)],
    }
  }

  /** One after the other: written at the same time, an older list could win and let a removed device in. */
  sync() {
    const done = this.syncing.then(() => this.render())
    this.syncing = done.catch(() => {})
    return done
  }

  /** Renders the gateway access file; again when a pairing window closes or a link runs out. */
  private async render() {
    const now = new Date()
    const windows = this.db
      .select()
      .from(schema.pairings)
      .where(and(isNull(schema.pairings.usedAt), gt(schema.pairings.expiresAt, now)))
      .all()
    const { ids, until } = this.allowedIds(now)
    const file = paths(this.config).irohEnv
    const next = renderAccess(ids, windows.length > 0)
    const current = existsSync(file) ? readFileSync(file, "utf8") : null
    if (current !== next) {
      await mkdir(dirname(file), { recursive: true, mode: 0o750 })
      // 0640: the gateway runs as agentbox-edge (group member) and re-reads this on SIGHUP.
      await writeFileAtomic(file, next, 0o640)
    }
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const closing = windows.map((w) => w.expiresAt.getTime())
    const ends = [...closing, ...until]
    if (ends.length > 0)
      this.timer = setTimeout(() => void this.sync(), Math.min(...ends) - now.getTime() + 500)
    const before = JSON.stringify(this.access)
    this.access = {
      devices: ids.sort(),
      pairingUntil: closing.length > 0 ? new Date(Math.max(...closing)) : null,
    }
    if (JSON.stringify(this.access) !== before) this.onAccess()
  }

  stop() {
    if (this.timer) clearTimeout(this.timer)
  }
}
