import type { Relay, RelayCheck, RelayInUse, RelaySettings } from "@workspace/contract"
import type { SecretStore } from "@workspace/infra/secrets"
import type { Kv } from "../kv"
import { log } from "../log"
import { isRelayToken, relayUrl } from "./env"

const OWN = "relay.own"
const CLOUD = "relay.cloud"
const AWAY = "relay.away"
const TOKEN = "relay.token"

const MINUTE = 60_000
const TICK_MS = 30_000
/** Without its relay for this long, the box goes to the public ones. */
const PATIENCE_MS = 2.5 * MINUTE
const FIRST_WAIT_MS = 5 * MINUTE
const LONGEST_WAIT_MS = 6 * 60 * MINUTE
/** Connected for this long, the relay counts as healthy again. */
const STABLE_MS = 10 * MINUTE

/** The box uses the public relays until `until`; the next time it waits `next` before it goes back. */
interface Away {
  until: number | null
  next: number
}

export interface RelayDeps {
  kv: Kv
  secrets: Pick<SecretStore, "has" | "reveal" | "set" | "delete">
  /** On a Cloud box the control plane names the relay. */
  managed: boolean
  /** From config.toml, until something is saved. */
  initial: string | null
  /** Gives the gateway its relay; null: the public ones. */
  apply: (relay: Relay | null) => Promise<void>
  check: (relay: Relay) => Promise<RelayCheck>
  answers: (url: string) => Promise<boolean>
  /** Of the running gateway; null while it does not answer. */
  isConnected: () => Promise<boolean | null>
  now?: () => number
}

/**
 * Which relay the box and its devices meet at. Always exactly one kind: with several, the gateway takes the
 * fastest, so "ours first, the public ones as a spare" is done here.
 */
export class RelayService {
  private timer: ReturnType<typeof setInterval> | null = null
  private lostAt: number | null = null
  private foundAt: number | null = null

  constructor(private readonly deps: RelayDeps) {}

  /** What was chosen. */
  private wanted(): Relay | null {
    const { kv, secrets, managed, initial } = this.deps
    if (managed) {
      const url = kv.get<string>(CLOUD)
      return url ? { url } : null
    }
    // An empty text: the public relays were chosen.
    const url = kv.get<string>(OWN) ?? initial
    if (!url) return null
    return secrets.has(TOKEN) ? { url, token: secrets.reveal(TOKEN) } : { url }
  }

  private away() {
    return this.deps.kv.get<Away>(AWAY)?.until != null
  }

  /** What the gateway uses now, and what goes into links; null: the public relays. */
  connection() {
    return this.away() ? null : this.wanted()
  }

  inUse(): RelayInUse {
    const relay = this.connection()
    return { relay, source: !relay ? "public" : this.deps.managed ? "cloud" : "own" }
  }

  async settings(): Promise<RelaySettings> {
    const wanted = this.wanted()
    const connected = (await this.deps.isConnected()) === true
    return {
      managed: this.deps.managed,
      // The address is nobody's business on a Cloud box.
      url: this.deps.managed ? null : (wanted?.url ?? null),
      hasToken: wanted?.token !== undefined,
      state: this.away() ? "away" : connected ? "connected" : "connecting",
    }
  }

  /** The relay from the form. Without a new token, the saved one counts as long as the address stays. */
  private entered(input: { url: string; token?: string }): Relay {
    const url = relayUrl(input.url)
    if (!url)
      throw new Error("This is not a valid address. It looks like https://relay.example.com")
    const saved = this.wanted()
    const token = input.token?.trim() ?? (saved?.url === url ? saved.token : undefined)
    if (token && !isRelayToken(token))
      throw new Error("The access key contains characters that are not allowed")
    return token ? { url, token } : { url }
  }

  check(input: { url: string; token?: string }) {
    return this.deps.check(this.entered(input))
  }

  /** Saves a relay that works; null goes back to the public ones. */
  async save(input: { url: string; token?: string } | null): Promise<RelayCheck> {
    const { kv, secrets, managed } = this.deps
    if (managed) throw new Error("Agentbox Cloud looks after the connection of this box")
    const relay = input && this.entered(input)
    const result = relay ? await this.deps.check(relay) : "ok"
    if (result !== "ok") return result
    if (relay?.token) await secrets.set(TOKEN, relay.token, "token")
    else await secrets.delete(TOKEN)
    kv.set(OWN, relay?.url ?? "")
    this.changed()
    return "ok"
  }

  /** What the control plane says. An older one says nothing: undefined. */
  setManaged(relay: { url: string } | null | undefined) {
    if (!this.deps.managed || relay === undefined) return
    const url = relay && relayUrl(relay.url)
    if (relay && !url) return log.warn("the control plane named an invalid relay")
    if ((url ?? "") === (this.deps.kv.get<string>(CLOUD) ?? "")) return
    this.deps.kv.set(CLOUD, url ?? "")
    this.changed()
  }

  /** Later, so that the answer to whoever changed it still gets through the old connection. */
  private changed() {
    this.deps.kv.delete(AWAY)
    setTimeout(() => void this.use(), 1000)
  }

  private async use() {
    this.lostAt = null
    this.foundAt = null
    await this.deps
      .apply(this.connection())
      .catch((err) => log.warn({ err: (err as Error).message }, "could not set the relay"))
  }

  async start() {
    await this.use()
    this.timer = setInterval(() => void this.tick(), TICK_MS)
    this.timer.unref?.()
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
  }

  /** Leaves a relay that does not work, and goes back once it answers. */
  async tick() {
    const { kv } = this.deps
    const now = (this.deps.now ?? Date.now)()
    const wanted = this.wanted()
    if (!wanted) return
    const away = kv.get<Away>(AWAY)
    if (away?.until != null) {
      if (now < away.until) return
      const back = await this.deps.answers(wanted.url)
      kv.set<Away>(AWAY, { ...away, until: back ? null : now + FIRST_WAIT_MS })
      if (!back) return
      log.info("back to the box's relay")
      return this.use()
    }
    const connected = await this.deps.isConnected()
    // The gateway itself is down: another relay would not help.
    if (connected === null) return
    if (connected) {
      this.lostAt = null
      this.foundAt ??= now
      if (away && now - this.foundAt >= STABLE_MS) kv.delete(AWAY)
      return
    }
    this.foundAt = null
    this.lostAt ??= now
    if (now - this.lostAt < PATIENCE_MS) return
    const wait = away?.next ?? FIRST_WAIT_MS
    kv.set<Away>(AWAY, { until: now + wait, next: Math.min(wait * 2, LONGEST_WAIT_MS) })
    log.warn("the box's relay does not work, using the public ones for now")
    await this.use()
  }
}
