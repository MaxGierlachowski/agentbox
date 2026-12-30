import { existsSync, readFileSync } from "node:fs"
import { mkdir } from "node:fs/promises"
import { dirname } from "node:path"
import type { Device, Identity, PairingWindow, Relay } from "@workspace/contract"
import type { Db } from "@workspace/infra/db"
import { schema } from "@workspace/infra/db"
import { writeFileAtomic } from "@workspace/infra/fs"
import { and, eq, gt, inArray, isNotNull, isNull, ne } from "drizzle-orm"
import { hashToken } from "../auth/auth"
import { cloudMode } from "../cloud/config"
import { type Config, paths } from "../config"
import { log } from "../log"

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
 * - otherwise: only paired endpoint ids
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

export class DeviceService {
  private timer: ReturnType<typeof setTimeout> | null = null
  /** Who may connect, as last rendered for the gateway. */
  access: { devices: string[]; pairingUntil: Date | null } = { devices: [], pairingUntil: null }

  constructor(
    private readonly db: Db,
    private readonly config: Config,
    /** The relay for new links; null: the public ones. */
    private readonly relay: () => Relay | null = () => null,
    /** `access` changed. */
    private readonly onAccess: () => void = () => {},
  ) {}

  list(): Device[] {
    return this.db
      .select()
      .from(schema.devices)
      .where(isNull(schema.devices.revokedAt))
      .all()
      .filter((d) => d.kind !== "edge")
      .map((d) => ({
        id: d.id,
        name: d.name,
        kind: d.kind as Device["kind"],
        irohId: d.irohId,
        createdAt: d.createdAt.toISOString(),
        lastSeenAt: d.lastSeenAt?.toISOString() ?? null,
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

  /** `member`: the team member who asks; the device then stays only as long as they may use the box. */
  async pairStart(
    kind: "phone" | "laptop" | "other",
    { member, memberName }: Pick<Identity, "member" | "memberName"> = {},
  ): Promise<PairingWindow> {
    const endpointId = await this.endpointId()
    if (!endpointId)
      throw new Error("The iroh gateway is not online yet. Check `systemctl status agentbox-iroh`.")
    const code = pairingCode()
    const expiresAt = new Date(Date.now() + PAIR_TTL_MS)
    this.db
      .insert(schema.pairings)
      .values({
        id: crypto.randomUUID(),
        codeHash: hashToken(code),
        kind,
        member,
        memberName,
        expiresAt,
      })
      .run()
    await this.sync()
    const relay = this.relay()
    const fragment = new URLSearchParams({
      iroh: endpointId,
      pair: code,
      base: "/hermes",
      ...(relay && { relay: relay.url }),
      ...(relay?.token && { rt: relay.token }),
    })
    return {
      endpointId,
      code,
      expiresAt: expiresAt.toISOString(),
      pwaLink: `${this.config.pwaUrl.replace(/\/$/, "")}/#${fragment}`,
      connectCommand: [
        relay?.token && `AGENTBOX_RELAY_TOKEN=${relay.token}`,
        `agentbox connect ${endpointId} --code ${code}`,
        relay && `--relay ${relay.url}`,
      ]
        .filter(Boolean)
        .join(" "),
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
    if (!window) return null
    const owner = this.db.select().from(schema.users).where(eq(schema.users.role, "owner")).get()
    if (!owner) return null
    const existing = this.db
      .select()
      .from(schema.devices)
      .where(eq(schema.devices.irohId, irohId))
      .get()
    const { kind, member, memberName } = window
    const label = name?.trim() || (kind === "laptop" ? "Laptop" : "Phone")
    let id: string
    if (existing) {
      id = existing.id
      this.db
        .update(schema.devices)
        .set({ revokedAt: null, name: label, kind, member, memberName, lastSeenAt: now })
        .where(eq(schema.devices.id, id))
        .run()
    } else {
      id = crypto.randomUUID()
      this.db
        .insert(schema.devices)
        .values({
          id,
          userId: owner.id,
          name: label,
          kind,
          member,
          memberName,
          irohId,
          createdAt: now,
          lastSeenAt: now,
        })
        .run()
    }
    await this.sync()
    log.info({ device: id }, "device paired")
    return { id, name: label }
  }

  /** The team members with a device on this box. */
  members() {
    const rows = this.db
      .selectDistinct({ member: schema.devices.member })
      .from(schema.devices)
      .where(and(isNotNull(schema.devices.member), isNull(schema.devices.revokedAt)))
      .all()
    return rows.map((r) => r.member as string).sort()
  }

  /** Disconnects the devices of people who may no longer use this box, and ends their codes. */
  async removeMembers(ids: string[]) {
    const now = new Date()
    this.db.delete(schema.pairings).where(inArray(schema.pairings.member, ids)).run()
    this.db
      .update(schema.devices)
      .set({ revokedAt: now })
      .where(and(inArray(schema.devices.member, ids), isNull(schema.devices.revokedAt)))
      .run()
    await this.sync()
    log.info({ people: ids.length }, "devices of former members removed")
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

  /** Renders the gateway access file from the registry; schedules the re-render at window close. */
  async sync() {
    const now = new Date()
    const open = this.db
      .select()
      .from(schema.pairings)
      .where(and(isNull(schema.pairings.usedAt), gt(schema.pairings.expiresAt, now)))
      .all()
    const ids = this.db
      .select({ irohId: schema.devices.irohId })
      .from(schema.devices)
      .where(isNull(schema.devices.revokedAt))
      .all()
      .map((d) => d.irohId)
    const file = paths(this.config).irohEnv
    const next = renderAccess(ids, open.length > 0)
    const current = existsSync(file) ? readFileSync(file, "utf8") : null
    if (current !== next) {
      await mkdir(dirname(file), { recursive: true, mode: 0o750 })
      // 0640: the gateway runs as agentbox-edge (group member) and re-reads this on SIGHUP.
      await writeFileAtomic(file, next, 0o640)
    }
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const closesAt = Math.max(0, ...open.map((w) => w.expiresAt.getTime()))
    if (closesAt) this.timer = setTimeout(() => void this.sync(), closesAt - now.getTime() + 500)
    const before = JSON.stringify(this.access)
    this.access = { devices: ids.sort(), pairingUntil: closesAt ? new Date(closesAt) : null }
    if (JSON.stringify(this.access) !== before) this.onAccess()
  }

  stop() {
    if (this.timer) clearTimeout(this.timer)
  }
}
