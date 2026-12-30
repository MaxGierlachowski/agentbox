import { CloudPerson, DoorDomain } from "@workspace/contract"
import { z } from "zod"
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
  /** Team members with a paired device. The answer names those who may no longer use the box. */
  members: string[]
  /** Endpoint ids that may connect: the relay of the control plane lets them in, too. */
  devices: string[]
  /** Until when somebody pairs a device whose id nobody knows yet. */
  pairing_until: string | null
  /** The setup is a chat in agentbox-ui (/hermes/setup), so the control plane opens it there. */
  setup_in_app: true
  /** The box mirrors the team, so the answer holds `people`. */
  members_in_box: boolean
}

export type BoxReport = Omit<BoxCallback, "box_id" | "version" | "setup_in_app" | "members_in_box">

/**
 * Report this often, even without a change. The answer says who may still come in, which has to count within 5
 * minutes: that leaves one for the next look and a slow answer.
 */
export const REPORT_EVERY_MS = 4 * 60_000
/** How often the state is sampled to report changes early. */
export const CHECK_EVERY_MS = 60_000
/** While the box starts: the customer watches the panel and waits for "Open". */
export const CHECK_STARTING_MS = 5_000
/** A box that cannot start, or is refused by the control plane, goes back to the slow pace. */
export const STARTING_FOR_MS = 15 * 60_000
const TIMEOUT_MS = 10_000
const ATTEMPTS = 3

/** What the control plane says back. Older ones leave fields out. */
interface Answer {
  gone?: string[]
  people?: unknown
  google?: boolean
  relay?: { url: string } | null
  /** Where the edge serves this box; missing without an edge. */
  host?: unknown
}

const People = z.array(CloudPerson)

export interface CallbackDeps {
  boxId: string
  version: string
  url: string
  token: string
  report: () => Promise<BoxReport>
  /** These members lost access to the box. */
  onGone?: (members: string[]) => Promise<void>
  /**
   * Everybody of the Cloud team who may use the box, as of `asOf`. Never called without a complete
   * list: a control plane that does not answer takes nobody's access away.
   */
  onPeople?: (people: CloudPerson[], asOf: Date) => Promise<void>
  /** The box's own address, null when it has none. */
  onHost?: (host: string | null) => void
  /** Whether the control plane can connect Google. */
  onGoogle?: (offered: boolean) => void
  /** The relay the box should use; null: the public ones, undefined: not said. */
  onRelay?: (relay: { url: string } | null | undefined) => void
  fetch?: typeof fetch
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  random?: () => number
}

/** Reports the box's state to the control plane every 4 minutes and when it changes. */
export class CloudCallback {
  private last: { body: string; open: boolean; at: number } | null = null
  private startedAt: number
  private running: Promise<boolean> | null = null
  private stopped = false
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly deps: CallbackDeps) {
    this.startedAt = this.now()
  }

  private now() {
    return (this.deps.now ?? Date.now)()
  }

  start() {
    this.stopped = false
    this.startedAt = this.now()
    void this.loop()
  }

  stop() {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
  }

  /** How long until the next look: short while the box still starts. */
  nextCheckMs() {
    const starting = !this.last?.open && this.now() - this.startedAt < STARTING_FOR_MS
    return starting ? CHECK_STARTING_MS : CHECK_EVERY_MS
  }

  private async loop() {
    await this.tick()
    if (this.stopped) return
    this.timer = setTimeout(() => void this.loop(), this.nextCheckMs())
    this.timer.unref?.()
  }

  /** Samples the state and sends it when it changed or is due. True when a report was accepted. */
  async tick(): Promise<boolean> {
    if (this.running) return false
    return this.run(false)
  }

  /** Asks for the people right now. False when the control plane did not answer. */
  async syncNow(): Promise<boolean> {
    // One that is under way may have been answered before the change somebody waits for.
    await this.running
    return this.running ?? this.run(true)
  }

  private run(always: boolean) {
    this.running = this.report(always).finally(() => {
      this.running = null
    })
    return this.running
  }

  private async report(always: boolean): Promise<boolean> {
    try {
      const body: BoxCallback = {
        box_id: this.deps.boxId,
        version: this.deps.version,
        ...(await this.deps.report()),
        setup_in_app: true,
        members_in_box: this.deps.onPeople !== undefined,
      }
      const json = JSON.stringify(body)
      const due = this.last?.body !== json || this.now() - this.last.at >= REPORT_EVERY_MS
      if (!due && !always) return false
      const asOf = new Date(this.now())
      const answer = await this.send(json)
      const sent = answer !== null
      // Healthy comes before the claim, which lets the edge in.
      if (sent) this.last = { body: json, open: body.healthy && body.edge_trusted, at: this.now() }
      if (answer) {
        this.deps.onGoogle?.(answer.google === true)
        this.deps.onRelay?.(answer.relay)
        this.deps.onHost?.(DoorDomain.safeParse(answer.host).data ?? null)
      }
      const people = this.deps.onPeople && People.safeParse(answer?.people)
      if (people?.success) await this.deps.onPeople?.(people.data, asOf)
      const gone = answer?.gone?.filter((id) => body.members.includes(id)) ?? []
      if (!people?.success && gone.length > 0) await this.deps.onGone?.(gone)
      return sent
    } catch (err) {
      log.warn({ err: (err as Error).message }, "cloud callback skipped")
      return false
    }
  }

  /** The control plane's answer, or null when it did not take the report. */
  private async send(body: string): Promise<Answer | null> {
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
        if (res.ok) return (await res.json().catch(() => ({}))) as Answer
        log.warn({ status: res.status }, "cloud callback rejected")
        // A client error will not fix itself within seconds; the next tick tries again.
        if (res.status < 500 && res.status !== 429) return null
      } catch (err) {
        log.warn({ err: (err as Error).message }, "cloud callback failed")
      }
    }
    return null
  }
}
