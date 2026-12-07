// Hosted box: reports its state to the control plane (cloud.md §6.4). Runs in the config server.
import { type BoxReport, REPORT_INTERVAL } from "@workspace/box-cloud"
import { log } from "../log"

/** How often the reporter looks for changes. */
export const REPORT_TICK_MS = 30_000

export interface ReporterDeps {
  url: string
  /** The callback token; null until the box is claimed. */
  token: () => string | null
  report: () => Promise<BoxReport>
  fetch?: typeof fetch
  now?: () => number
}

/**
 * Posts the report on start, whenever it changes and every REPORT_INTERVAL seconds. A failed post
 * is retried with backoff (30 s doubling, at most the interval). Logs never carry the token.
 */
export class Reporter {
  private sent: string | null = null
  private sentAt = 0
  private failures = 0
  private retryAt = 0
  private busy = false
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(private readonly d: ReporterDeps) {}

  private now() {
    return this.d.now?.() ?? Date.now()
  }

  /** One check; true when a report was posted successfully. */
  async tick() {
    if (this.busy) return false
    this.busy = true
    try {
      const token = this.d.token()
      if (!token) return false
      let body: string
      try {
        body = JSON.stringify(await this.d.report())
      } catch (err) {
        log.warn({ reason: (err as Error).message }, "box report: could not collect state")
        return false
      }
      const now = this.now()
      const due = body !== this.sent || now - this.sentAt >= REPORT_INTERVAL * 1000
      if (!due || now < this.retryAt) return false
      try {
        const res = await (this.d.fetch ?? fetch)(this.d.url, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body,
          signal: AbortSignal.timeout(10_000),
        })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        this.sent = body
        this.sentAt = now
        this.failures = 0
        this.retryAt = 0
        return true
      } catch (err) {
        this.failures++
        const wait = Math.min(REPORT_TICK_MS * 2 ** (this.failures - 1), REPORT_INTERVAL * 1000)
        this.retryAt = now + wait
        log.warn(
          { reason: (err as Error).message, failures: this.failures, retryInMs: wait },
          "box report failed",
        )
        return false
      }
    } finally {
      this.busy = false
    }
  }

  start() {
    void this.tick()
    this.timer = setInterval(() => void this.tick(), REPORT_TICK_MS)
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
  }
}
