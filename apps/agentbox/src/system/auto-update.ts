import { join } from "node:path"
import { type Config, paths } from "../config"
import { execOk } from "../exec"
import type { Kv } from "../kv"
import { log } from "../log"
import type { SystemService } from "./service"

const ON = "update.auto"
const TRIED = "update.autoTried"
const EVERY_MS = 15 * 60_000
/** The hours of the night (on the owner's clock) in which an update may start. */
const NIGHT = [3, 4]

const hourIn = (timeZone: string, at: Date) =>
  Number(new Intl.DateTimeFormat("en", { hour: "numeric", hourCycle: "h23", timeZone }).format(at))

/** Does Ace or a coding agent work on something that an update would cut off? */
export async function boxIsBusy(config: Config) {
  const gateway = await Bun.file(join(paths(config).hermesHome, "gateway_state.json")).json()
  const runs = gateway.platforms?.api_server?.metrics?.active_runs ?? 0
  if (gateway.active_agents > 0 || runs > 0) return true
  const agents = await execOk(["paseo", "ls", "--all", "--global", "--json"], { timeoutMs: 30_000 })
  return (JSON.parse(agents.stdout) as { status: string }[]).some((a) => a.status === "running")
}

/**
 * What a box does at night while nothing works on it: installs a new release, when the owner wants
 * that, and restarts services that still run on libraries an Ubuntu update replaced.
 */
export class AutoUpdate {
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(
    private readonly d: {
      kv: Kv
      /** Until the owner chooses. */
      onByDefault: boolean
      system: Pick<SystemService, "update" | "startUpdate">
      timezone: () => string
      busy: () => Promise<boolean>
      restartOutdated: () => Promise<unknown>
    },
  ) {}

  get on() {
    return this.d.kv.get<boolean>(ON) ?? this.d.onByDefault
  }

  set on(value: boolean) {
    this.d.kv.set(ON, value)
  }

  /** A box that cannot tell counts as busy: nothing is cut off by mistake. */
  busy() {
    return this.d.busy().catch(() => true)
  }

  start() {
    this.timer = setInterval(
      () =>
        void this.tick().catch((err) =>
          log.warn({ err: (err as Error).message.slice(0, 200) }, "automatic update failed"),
        ),
      EVERY_MS,
    )
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
  }

  async tick(now = new Date()) {
    if (!NIGHT.includes(hourIn(this.d.timezone(), now))) return
    if (await this.install()) return
    if (!(await this.d.busy())) await this.d.restartOutdated()
  }

  /** Returns whether an update started. */
  private async install() {
    if (!this.on) return false
    const { available, latest, running } = await this.d.system.update()
    // A release that failed once waits for the owner instead of failing every night.
    if (!available || !latest || running || this.d.kv.get<string>(TRIED) === latest) return false
    if (await this.d.busy()) return false
    // Before the start: the update restarts this service.
    this.d.kv.set(TRIED, latest)
    log.info({ latest }, "automatic update")
    try {
      await this.d.system.startUpdate(latest)
      return true
    } catch (err) {
      // It did not even start: that says nothing about the release, so try again.
      this.d.kv.delete(TRIED)
      throw err
    }
  }
}
