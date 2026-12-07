// In-memory provider for tests and `bun run dev`. Servers change state on the injected clock
// (a boot takes `bootMs`), and failures can be injected per operation.
import type { Clock } from "../runtime"
import {
  type BoxProvider,
  type CreateServer,
  ProviderError,
  type Server,
  type ServerStatus,
  type Usage,
} from "./provider"

type Op = "create" | "get" | "list" | "powerOn" | "powerOff" | "delete" | "findImage" | "usage"

interface FakeServer extends Server {
  serverType: string
  location: string
  image: string
  userData: string
  next?: { status: ServerStatus; at: number }
}

export class FakeProvider implements BoxProvider {
  readonly servers = new Map<string, FakeServer>()
  /** Every server ever created, also deleted ones. */
  readonly created: FakeServer[] = []
  bootMs = 30_000
  powerMs = 10_000
  /** Servers never leave `initializing`, like a boot that hangs. */
  hangBoots = false
  /** Server types that are sold out everywhere. */
  readonly unavailableTypes = new Set<string>()
  /** Snapshots by id with their labels, newest last. */
  readonly images = new Map<string, Record<string, string>>()
  /** Usage per server id; servers without an entry report nothing yet. */
  readonly usages = new Map<string, Usage>()
  private readonly failures: { op: Op; error: Error }[] = []
  private seq = 0

  constructor(private readonly clock: Clock) {}

  /** The next call of `op` throws `error`. */
  failNext(op: Op, error: Error = new ProviderError("injected failure", "server_error", 500)) {
    this.failures.push({ op, error })
  }

  async create(input: CreateServer) {
    this.maybeFail("create")
    const serverType = input.serverTypes.find((t) => !this.unavailableTypes.has(t))
    if (!serverType) throw new ProviderError("no server type available", "resource_unavailable")
    const id = String(1000 + ++this.seq)
    const s: FakeServer = {
      id,
      name: input.name,
      status: "initializing",
      labels: { ...input.labels },
      ipv4: `192.0.2.${this.seq % 250}`,
      createdAt: this.clock.now(),
      serverType,
      location: input.location,
      image: input.image,
      userData: input.userData,
      next: this.hangBoots ? undefined : { status: "running", at: this.later(this.bootMs) },
    }
    this.servers.set(id, s)
    this.created.push(s)
    return this.view(s)
  }

  async get(id: string) {
    this.maybeFail("get")
    const s = this.servers.get(id)
    return s ? this.view(s) : null
  }

  async list(labels: Record<string, string>) {
    this.maybeFail("list")
    return [...this.servers.values()]
      .filter((s) => Object.entries(labels).every(([k, v]) => s.labels[k] === v))
      .map((s) => this.view(s))
  }

  async powerOn(id: string) {
    this.maybeFail("powerOn")
    const s = this.must(id)
    this.settle(s)
    if (s.status === "off") {
      s.status = "starting"
      s.next = { status: "running", at: this.later(this.powerMs) }
    }
  }

  async powerOff(id: string) {
    this.maybeFail("powerOff")
    const s = this.must(id)
    this.settle(s)
    if (s.status === "running") {
      s.status = "stopping"
      s.next = { status: "off", at: this.later(this.powerMs) }
    }
  }

  async delete(id: string) {
    this.maybeFail("delete")
    this.servers.delete(id)
  }

  async findImage(labels: Record<string, string>) {
    this.maybeFail("findImage")
    const hits = [...this.images].filter(([, l]) =>
      Object.entries(labels).every(([k, v]) => l[k] === v),
    )
    return hits.at(-1)?.[0] ?? null
  }

  async usage(id: string) {
    this.maybeFail("usage")
    return this.usages.get(id) ?? null
  }

  private later = (ms: number) => this.clock.now().getTime() + ms

  private maybeFail(op: Op) {
    const i = this.failures.findIndex((f) => f.op === op)
    if (i >= 0) throw this.failures.splice(i, 1)[0]?.error
  }

  private must(id: string) {
    const s = this.servers.get(id)
    if (!s) throw new ProviderError(`server ${id} not found`, "not_found", 404)
    return s
  }

  private settle(s: FakeServer) {
    if (s.next && s.next.at <= this.clock.now().getTime()) {
      s.status = s.next.status
      s.next = undefined
    }
  }

  private view(s: FakeServer): FakeServer {
    this.settle(s)
    return { ...s, labels: { ...s.labels } }
  }
}
