import type { BoxSize, Location } from "@workspace/cloud-contract"
import { randomBytes } from "../lib/crypto"
import type { Fetch } from "../lib/fetch"
import {
  BASE_IMAGE,
  type BoxProvider,
  boxLabels,
  type CreateServerInput,
  ENV_LABEL,
  NoCapacityError,
  SERVER_TYPES,
  type Server,
  type ServerBackup,
  type ServerStatus,
} from "./types"

export const HETZNER_API = "https://api.hetzner.cloud/v1"

interface HcloudServer {
  id: number
  status: string
  labels: Record<string, string>
  /** null while backups are off. */
  backup_window?: string | null
}

const STATUSES: ServerStatus[] = [
  "initializing",
  "starting",
  "running",
  "stopping",
  "off",
  "deleting",
]

/** Our account is at its limit, or Hetzner has none left of this server type. */
const FULL_CODES = ["resource_limit_exceeded", "resource_unavailable"]

const toServer = (s: HcloudServer): Server => ({
  id: String(s.id),
  status: (STATUSES as string[]).includes(s.status) ? (s.status as ServerStatus) : "unknown",
  labels: s.labels ?? {},
  backups: Boolean(s.backup_window),
})

/** Hetzner Cloud (or apps/box-runner, which speaks the same API) over plain fetch. Errors carry the HTTP status, never the token. */
export class HetznerProvider implements BoxProvider {
  readonly kind = "hetzner" as const

  /** Set on every server and in every search, so environments never touch each other's servers. */
  private readonly own: Record<string, string>

  constructor(
    private readonly token: string,
    private readonly http: Fetch = (input, init) => fetch(input, init),
    private readonly api: string = HETZNER_API,
    environment?: string,
    private readonly image: string = BASE_IMAGE,
  ) {
    this.own = environment ? { [ENV_LABEL]: environment } : {}
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T | null> {
    const res = await this.http(`${this.api}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    if (!res.ok) {
      const err = (await res.json().catch(() => null)) as { error?: { code?: string } } | null
      // Only the API's own answer means "gone": a proxy in between can answer 404 as well.
      if (res.status === 404 && err?.error?.code === "not_found") return null
      const message = `hetzner ${method} ${path.split("?")[0]}: ${res.status} ${err?.error?.code ?? ""}`
      if (FULL_CODES.includes(err?.error?.code ?? "")) throw new NoCapacityError(message)
      throw new Error(message)
    }
    return res.status === 204 ? null : ((await res.json()) as T)
  }

  async freePlaces(size: BoxSize, location: Location) {
    // Hetzner only says whether a server type can be ordered in a location, the box runner how often.
    if (this.api === HETZNER_API) {
      const types = await this.call<{
        server_types: { locations: { name: string; available: boolean }[] }[]
      }>("GET", `/server_types?name=${SERVER_TYPES[size]}`)
      const here = types?.server_types[0]?.locations.find((l) => l.name === location)
      return here?.available ? Number.POSITIVE_INFINITY : 0
    }
    const res = await this.call<{ free?: number; available: boolean }>("GET", "/capacity")
    // A runner from before `free` only says whether there is room.
    return res?.free ?? (res?.available ? 1 : 0)
  }

  async create(input: CreateServerInput): Promise<Server> {
    const suffix = [...randomBytes(3)].map((b) => b.toString(16).padStart(2, "0")).join("")
    const res = await this.call<{ server: HcloudServer }>("POST", "/servers", {
      name: `ab-${input.name}-${suffix}`,
      server_type: SERVER_TYPES[input.size],
      location: input.location,
      // The API takes names as text and snapshot ids as numbers.
      image: /^\d+$/.test(this.image) ? Number(this.image) : this.image,
      user_data: input.userData,
      labels: { ...boxLabels(input.boxId), ...this.own },
      start_after_create: true,
      public_net: { enable_ipv4: true, enable_ipv6: true },
    })
    if (!res) throw new Error("hetzner create: empty response")
    return toServer(res.server)
  }

  async get(id: string) {
    const res = await this.call<{ server: HcloudServer }>(
      "GET",
      `/servers/${encodeURIComponent(id)}`,
    )
    return res ? toServer(res.server) : null
  }

  async start(id: string) {
    await this.call("POST", `/servers/${encodeURIComponent(id)}/actions/poweron`)
  }

  async stop(id: string) {
    await this.call("POST", `/servers/${encodeURIComponent(id)}/actions/shutdown`)
  }

  async powerOff(id: string) {
    await this.call("POST", `/servers/${encodeURIComponent(id)}/actions/poweroff`)
  }

  async destroy(id: string) {
    await this.call("DELETE", `/servers/${encodeURIComponent(id)}`)
  }

  /** The box runner speaks this API too, but has no backups. */
  get hasBackups() {
    return this.api === HETZNER_API
  }

  async enableBackups(id: string) {
    await this.call("POST", `/servers/${encodeURIComponent(id)}/actions/enable_backup`)
  }

  async listBackups(id: string): Promise<ServerBackup[]> {
    const query = `type=backup&status=available&sort=created:desc&bound_to=${encodeURIComponent(id)}`
    const res = await this.call<{ images: { id: number; created: string }[] }>(
      "GET",
      `/images?${query}`,
    )
    return (res?.images ?? []).map((i) => ({
      id: String(i.id),
      createdAt: Date.parse(i.created),
    }))
  }

  async restore(id: string, backupId: string) {
    await this.call("POST", `/servers/${encodeURIComponent(id)}/actions/rebuild`, {
      image: Number(backupId),
    })
  }

  async listByLabel(labels: Record<string, string>) {
    const selector = Object.entries({ ...labels, ...this.own })
      .map(([k, v]) => `${k}=${v}`)
      .join(",")
    const out: Server[] = []
    for (let page = 1; page <= 50; page++) {
      const res = await this.call<{
        servers: HcloudServer[]
        meta?: { pagination?: { next_page: number | null } }
      }>("GET", `/servers?label_selector=${encodeURIComponent(selector)}&per_page=50&page=${page}`)
      out.push(...(res?.servers ?? []).map(toServer))
      if (!res?.meta?.pagination?.next_page) break
    }
    return out
  }
}
