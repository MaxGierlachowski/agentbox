import { hostApply } from "../host/helper"
import type { Kv } from "../kv"
import { log } from "../log"

const PENDING = "hermes.restartPending"

/** Restarts Hermes for changes it only reads at its start (connectors, its login, groups). */
export class HermesRestart {
  private waiting: Promise<void> | null = null

  constructor(
    private readonly kv: Kv,
    private readonly host: typeof hostApply = hostApply,
  ) {}

  /** Remembers that a restart is due, also when agentbox itself stops before it happened. */
  needed() {
    this.kv.set(PENDING, crypto.randomUUID())
  }

  /** Restarts Hermes if it is due, once it has finished what it is doing. Never throws. */
  whenIdle(): Promise<void> {
    this.waiting ??= this.untilDone("restart-idle")
      .catch((err) => log.warn({ err: (err as Error).message.slice(0, 200) }, "restart failed"))
      .finally(() => {
        this.waiting = null
      })
    return this.waiting
  }

  /** Restarts Hermes at once and cuts off what it is doing. */
  now() {
    this.needed()
    return this.untilDone("restart")
  }

  private async untilDone(action: "restart" | "restart-idle") {
    // Something that changed during the restart may have come too late for it.
    for (let due = this.due(); due; due = this.due()) {
      await this.host({ action, unit: "hermes" })
      if (this.due() === due) this.kv.delete(PENDING)
    }
  }

  private due() {
    return this.kv.get<string>(PENDING)
  }
}
