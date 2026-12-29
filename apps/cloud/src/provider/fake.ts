import type { Location } from "@workspace/cloud-contract"
import { type Db, fakeServers } from "@workspace/cloud-db"
import { eq } from "drizzle-orm"
import { newId } from "../lib/crypto"
import {
  type BoxProvider,
  boxLabels,
  type CreateServerInput,
  NoCapacityError,
  SERVER_TYPES,
  type Server,
  type ServerStatus,
} from "./types"

/** Seconds after creation at which a fake server reaches each boot phase. */
export const FAKE_BOOT = { starting: 8, running: 15 }

const DAY_MS = 24 * 60 * 60_000

export type FakeOperation = "create" | "start" | "stop" | "destroy" | "restore"

/**
 * A provider without a cloud: servers live in D1 (so they survive Worker invocations) and boot
 * by wall clock. `failNext` injects failures for tests.
 */
export class FakeProvider implements BoxProvider {
  readonly kind = "fake" as const
  readonly locations: Location[] = ["fsn1", "nbg1", "hel1"]
  /** The guest ignores shutdown requests. */
  ignoreShutdown = false
  /** How many servers fit. */
  places = Number.POSITIVE_INFINITY
  readonly hasBackups = true
  readonly withBackups = new Set<string>()
  readonly failNext: Partial<Record<FakeOperation, number>> = {}

  constructor(
    private readonly db: Db,
    private readonly now: () => number,
  ) {}

  private maybeFail(op: FakeOperation) {
    const left = this.failNext[op] ?? 0
    if (left > 0) {
      this.failNext[op] = left - 1
      throw new Error(`fake provider: injected ${op} failure`)
    }
  }

  private status(row: typeof fakeServers.$inferSelect): ServerStatus {
    if (row.power === "off") return "off"
    const age = (this.now() - row.createdAt) / 1000
    if (age < FAKE_BOOT.starting) return "initializing"
    if (age < FAKE_BOOT.running) return "starting"
    return "running"
  }

  private toServer(row: typeof fakeServers.$inferSelect): Server {
    return {
      id: row.id,
      status: this.status(row),
      labels: JSON.parse(row.labels),
      backups: this.withBackups.has(row.id),
    }
  }

  async freePlaces() {
    return this.places - (await this.db.$count(fakeServers))
  }

  async create(input: CreateServerInput): Promise<Server> {
    if ((await this.freePlaces()) <= 0) throw new NoCapacityError("fake provider: full")
    this.maybeFail("create")
    const now = this.now()
    const row = {
      id: newId("srv"),
      name: input.name,
      labels: JSON.stringify(boxLabels(input.boxId)),
      location: input.location,
      serverType: SERVER_TYPES[input.size],
      power: "running",
      createdAt: now,
      powerChangedAt: now,
    }
    await this.db.insert(fakeServers).values(row)
    return this.toServer(row)
  }

  async get(id: string) {
    const row = await this.db.query.fakeServers.findFirst({ where: eq(fakeServers.id, id) })
    return row ? this.toServer(row) : null
  }

  private async setPower(id: string, power: "running" | "off") {
    await this.db
      .update(fakeServers)
      .set({ power, powerChangedAt: this.now() })
      .where(eq(fakeServers.id, id))
  }

  async start(id: string) {
    this.maybeFail("start")
    await this.setPower(id, "running")
  }

  async stop(id: string) {
    this.maybeFail("stop")
    if (!this.ignoreShutdown) await this.powerOff(id)
  }

  async powerOff(id: string) {
    await this.setPower(id, "off")
  }

  async destroy(id: string) {
    this.maybeFail("destroy")
    await this.db.delete(fakeServers).where(eq(fakeServers.id, id))
  }

  async enableBackups(id: string) {
    this.withBackups.add(id)
  }

  /** One right after the first boot, then one a day, the last seven. */
  async listBackups(id: string) {
    const row = await this.db.query.fakeServers.findFirst({ where: eq(fakeServers.id, id) })
    if (!row) return []
    const first = row.createdAt + FAKE_BOOT.running * 1000
    const days = Math.floor((this.now() - first) / DAY_MS)
    return Array.from({ length: days + 1 }, (_, day) => ({
      id: `${id}-${day}`,
      createdAt: first + day * DAY_MS,
    }))
      .reverse()
      .slice(0, 7)
  }

  async restore(id: string) {
    this.maybeFail("restore")
    await this.setPower(id, "running")
  }

  async listByLabel(labels: Record<string, string>) {
    const rows = await this.db.select().from(fakeServers)
    return rows
      .map((r) => this.toServer(r))
      .filter((s) => Object.entries(labels).every(([k, v]) => s.labels[k] === v))
  }
}
