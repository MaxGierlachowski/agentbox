// Hetzner Cloud REST API (https://docs.hetzner.cloud) through fetch. The shared firewall from
// infra/modules/hetzner applies to every server labelled agentbox-role=box; HCLOUD_FIREWALL_ID
// attaches it at creation too, so a box is never reachable for a moment.
import {
  type BoxProvider,
  type CreateServer,
  ProviderError,
  type Server,
  type ServerStatus,
  type Usage,
} from "./provider"

interface HetznerServer {
  id: number
  name: string
  status: ServerStatus
  created: string
  labels: Record<string, string>
  public_net?: { ipv4?: { ip: string } | null }
}

/** Codes after which the next server type may still work. */
const TRY_NEXT_TYPE = new Set(["resource_unavailable", "placement_error"])

export interface HetznerOptions {
  token: string
  firewallId?: string
  baseUrl?: string
  fetch?: typeof fetch
}

export class HetznerProvider implements BoxProvider {
  private readonly base: string
  private readonly fetch: typeof fetch

  constructor(private readonly o: HetznerOptions) {
    this.base = o.baseUrl ?? "https://api.hetzner.cloud/v1"
    this.fetch = o.fetch ?? fetch
  }

  async create(input: CreateServer) {
    let last: unknown = new ProviderError("no server type given", "invalid_input")
    for (const serverType of input.serverTypes) {
      try {
        const body = {
          name: input.name,
          server_type: serverType,
          location: input.location,
          image: input.image,
          labels: input.labels,
          user_data: input.userData,
          start_after_create: true,
          public_net: { enable_ipv4: true, enable_ipv6: true },
          ...(this.o.firewallId ? { firewalls: [{ firewall: Number(this.o.firewallId) }] } : {}),
        }
        const res = await this.call<{ server: HetznerServer }>("POST", "/servers", body)
        return toServer(res.server)
      } catch (err) {
        last = err
        if (!(err instanceof ProviderError && TRY_NEXT_TYPE.has(err.code))) throw err
      }
    }
    throw last
  }

  async get(id: string) {
    try {
      return toServer((await this.call<{ server: HetznerServer }>("GET", `/servers/${id}`)).server)
    } catch (err) {
      if (err instanceof ProviderError && err.code === "not_found") return null
      throw err
    }
  }

  async list(labels: Record<string, string>) {
    const out: Server[] = []
    for (let page: number | null = 1; page; ) {
      const q = new URLSearchParams({
        label_selector: selector(labels),
        page: String(page),
        per_page: "50",
      })
      const res: {
        servers: HetznerServer[]
        meta: { pagination: { next_page: number | null } }
      } = await this.call("GET", `/servers?${q}`)
      out.push(...res.servers.map(toServer))
      page = res.meta.pagination.next_page
    }
    return out
  }

  async powerOn(id: string) {
    await this.call("POST", `/servers/${id}/actions/poweron`)
  }

  async powerOff(id: string) {
    await this.call("POST", `/servers/${id}/actions/shutdown`)
  }

  async delete(id: string) {
    try {
      await this.call("DELETE", `/servers/${id}`)
    } catch (err) {
      if (!(err instanceof ProviderError && err.code === "not_found")) throw err
    }
  }

  async findImage(labels: Record<string, string>) {
    const q = new URLSearchParams({
      type: "snapshot",
      status: "available",
      sort: "created:desc",
      label_selector: selector(labels),
    })
    const res = await this.call<{ images: { id: number }[] }>("GET", `/images?${q}`)
    return res.images[0] ? String(res.images[0].id) : null
  }

  async usage(id: string, seconds: number): Promise<Usage | null> {
    const end = new Date()
    const q = new URLSearchParams({
      type: "cpu,network",
      start: new Date(end.getTime() - seconds * 1000).toISOString(),
      end: end.toISOString(),
      step: "60",
    })
    const res = await this.call<{
      metrics: { time_series: Record<string, { values: [number, string][] }> }
    }>("GET", `/servers/${id}/metrics?${q}`)
    const series = res.metrics.time_series
    const cpu = average(series.cpu?.values)
    const egress = average(series["network.0.bandwidth.out"]?.values)
    return cpu == null || egress == null ? null : { cpu, egressBytesPerSecond: egress }
  }

  /** Starts a snapshot of a (powered off) server; returns the image id. */
  async snapshot(id: string, description: string, labels: Record<string, string>) {
    const body = { type: "snapshot", description, labels }
    const res = await this.call<{ image: { id: number } }>(
      "POST",
      `/servers/${id}/actions/create_image`,
      body,
    )
    return String(res.image.id)
  }

  async imageStatus(id: string) {
    return (await this.call<{ image: { status: string } }>("GET", `/images/${id}`)).image.status
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.fetch(`${this.base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.o.token}`,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    })
    const json = (await res.json().catch(() => ({}))) as {
      error?: { code: string; message: string }
    }
    if (!res.ok || json.error) {
      const code = json.error?.code ?? (res.status === 404 ? "not_found" : `http_${res.status}`)
      const message = json.error?.message ?? res.statusText
      throw new ProviderError(
        `hetzner ${method} ${path.split("?")[0]}: ${message}`,
        code,
        res.status,
      )
    }
    return json as T
  }
}

function toServer(s: HetznerServer): Server {
  return {
    id: String(s.id),
    name: s.name,
    status: s.status,
    labels: s.labels,
    ipv4: s.public_net?.ipv4?.ip ?? null,
    createdAt: new Date(s.created),
  }
}

const selector = (labels: Record<string, string>) =>
  Object.entries(labels)
    .map(([k, v]) => `${k}=${v}`)
    .join(",")

function average(values: [number, string][] | undefined) {
  const n = (values ?? []).map(([, v]) => Number(v)).filter(Number.isFinite)
  return n.length ? n.reduce((a, b) => a + b, 0) / n.length : null
}
