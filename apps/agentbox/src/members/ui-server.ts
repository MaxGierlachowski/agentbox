import type { BoxNews } from "@workspace/contract"
import { log } from "../log"
import type { TeamNews } from "./service"

const INTERNAL = "http://127.0.0.1:8787/api/internal"
const TIMEOUT_MS = 5000
const RETRY_MS = 5000
/** An agentbox-ui from before the team never takes it. */
const RETRIES = 60

type Notice = { title: string; text: string; group?: string; section?: string; people: string[] }

/** What agentbox tells agentbox-ui on the box, and asks it. */
export class UiServer {
  private stopped = false

  constructor(
    private readonly d: {
      proxySecret: () => string | null
      notifyToken: () => string | null | undefined
      notifyUrl: () => string | null | undefined
    },
  ) {}

  private call(path: string, body?: unknown) {
    return fetch(`${INTERNAL}/${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        "x-agentbox-proxy-secret": this.d.proxySecret() ?? "",
        "content-type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  }

  /** Ends the live connections of these people; the app comes back with the new rights. */
  async changed(people: TeamNews) {
    const res = await this.call("members", { people })
    if (!res.ok) throw new Error(`agentbox-ui answered ${res.status}`)
  }

  /** After a start agentbox-ui hears once about everybody, for the notifications of those who are not there. */
  async start(everybody: () => TeamNews) {
    for (let i = 0; i < RETRIES && !this.stopped; i++) {
      const isTold = await this.changed(everybody()).then(
        () => true,
        () => false,
      )
      if (isTold) return
      await Bun.sleep(RETRY_MS)
    }
  }

  stop() {
    this.stopped = true
  }

  /** Whose messages Ace and his coding agents work on right now; null when there is no answer. */
  async asking(): Promise<string[] | null> {
    try {
      const res = await this.call("asking")
      const { people } = (await res.json()) as { people?: unknown }
      return res.ok && Array.isArray(people) ? people.map(String) : null
    } catch {
      return null
    }
  }

  /** Not a notice like the others: Ace knows the token for those and could make one up. */
  async signedIn(person: string, device: { id: string; name: string }) {
    const at = Math.floor(Date.now() / 1000)
    await this.call("signin", { person, device, at }).catch(() =>
      log.warn("could not tell the app about a new device"),
    )
  }

  /** About other boxes. Null when it did not take it. */
  async boxes(news: BoxNews): Promise<unknown> {
    try {
      const res = await this.call("boxes", news)
      return res.ok ? await res.json().catch(() => ({})) : null
    } catch {
      return null
    }
  }

  /** A notice in the inbox of `people`. */
  async notify(notice: Notice) {
    const token = this.d.notifyToken()
    const url = this.d.notifyUrl()
    if (!token || !url) return
    await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ group: "Agentbox", ...notice }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }).catch(() => log.warn("could not send a notice to the app"))
  }
}
