import { log } from "../log"

/**
 * Body of `POST <callback url>` (ADR 0016, cloud.md §6.4). Declared here on purpose: the box never
 * imports cloud packages. Nothing else leaves the box: no secrets, logs or content.
 */
export interface BoxCallback {
  box_id: string
  version: string
  healthy: boolean
  onboarding_complete: boolean
  ai_connected: boolean
  /** The iroh gateway's endpoint id, or "" while unknown. */
  endpoint_id: string
  /** The edge from cloud.toml may connect, so the control plane can offer "Open". */
  edge_trusted: boolean
}

export type BoxReport = Omit<BoxCallback, "box_id" | "version">

/** Report at least this often, even without a change. */
export const REPORT_EVERY_MS = 5 * 60_000
/** How often the state is sampled to report changes early. */
export const CHECK_EVERY_MS = 60_000
/** Until the box is healthy: the customer watches the panel and waits for "Ready". */
export const CHECK_STARTING_MS = 5_000
const TIMEOUT_MS = 10_000
const ATTEMPTS = 3

export interface CallbackDeps {
  boxId: string
  version: string
  url: string
  token: string
  report: () => Promise<BoxReport>
  fetch?: typeof fetch
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  random?: () => number
}

/** Reports the box's state to the control plane every 5 minutes and when it changes. */
export class CloudCallback {
  private last: { body: string; healthy: boolean; at: number } | null = null
  private busy = false
  private stopped = false
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly deps: CallbackDeps) {}

  start() {
    this.stopped = false
    void this.loop()
  }

  stop() {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
  }

  /** How long until the next look: short while the box still starts. */
  nextCheckMs() {
    return this.last?.healthy ? CHECK_EVERY_MS : CHECK_STARTING_MS
  }

  private async loop() {
    await this.tick()
    if (this.stopped) return
    this.timer = setTimeout(() => void this.loop(), this.nextCheckMs())
    this.timer.unref?.()
  }

  /** Samples the state and sends it when it changed or is due. True when a report was accepted. */
  async tick(): Promise<boolean> {
    if (this.busy) return false
    this.busy = true
    try {
      const now = this.deps.now ?? Date.now
      const body: BoxCallback = {
        box_id: this.deps.boxId,
        version: this.deps.version,
        ...(await this.deps.report()),
      }
      const json = JSON.stringify(body)
      if (this.last?.body === json && now() - this.last.at < REPORT_EVERY_MS) return false
      const sent = await this.send(json)
      if (sent) this.last = { body: json, healthy: body.healthy, at: now() }
      return sent
    } catch (err) {
      log.warn({ err: (err as Error).message }, "cloud callback skipped")
      return false
    } finally {
      this.busy = false
    }
  }

  private async send(body: string) {
    const fetchFn = this.deps.fetch ?? fetch
    const sleep = this.deps.sleep ?? Bun.sleep
    const random = this.deps.random ?? Math.random
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      // Jittered backoff (about 2 s, 4 s) so a fleet restart does not call back in lockstep.
      if (attempt) await sleep(2000 * 2 ** (attempt - 1) * (0.5 + random()))
      try {
        const res = await fetchFn(this.deps.url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${this.deps.token}`,
            "content-type": "application/json",
          },
          body,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        })
        if (res.ok) return true
        log.warn({ status: res.status }, "cloud callback rejected")
        // A client error will not fix itself within seconds; the next tick tries again.
        if (res.status < 500 && res.status !== 429) return false
      } catch (err) {
        log.warn({ err: (err as Error).message }, "cloud callback failed")
      }
    }
    return false
  }
}
