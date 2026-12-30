import { lookup } from "node:dns/promises"
import { existsSync, readFileSync } from "node:fs"
import type { DoorCheck, SignInDoor } from "@workspace/contract"
import { randomToken } from "../auth/auth"

const TIMEOUT_MS = 10_000
/** Caddy's listener for tunnels that run on the box itself. */
const LOCAL = "http://127.0.0.1:8080"

const TEXTS: Record<DoorCheck["result"], string> = {
  ok: "Your box answers at this address.",
  name: "This domain leads nowhere yet. Add it at your DNS provider.",
  unreachable: "Nothing answers at this address. Check the port of your proxy or tunnel.",
  certificate: "The address has no valid certificate.",
  other: "Something else answers at this address. Check where your proxy sends it.",
}
const HOST_LOST =
  "Your box answers, but the proxy does not pass on the domain, so all of the box is open there. Let it keep the Host header."

/** The line in the file Caddy imports, see `(door)` in the Caddyfile. Root writes it: `host apply door`. */
export const doorLine = (domain: string) => `import door ${domain}\n`

/** Signing in from outside at a domain of the owner, who leads it here with a proxy or tunnel (ADR 0026). */
export class Door {
  /** A check that is under way, and how it came in. */
  private readonly checks = new Map<string, "door" | "elsewhere" | null>()

  constructor(
    private readonly d: {
      file: string
      lanUrl: string | null
      isHosted: boolean
      /** Hosted: the address the edge serves the box at. */
      hostedAt?: () => string | null
      apply: (domain: string | null) => Promise<unknown>
      fetch?: typeof fetch
      lookup?: (domain: string) => Promise<unknown>
    },
  ) {}

  domain() {
    const { file } = this.d
    const line = existsSync(file) ? readFileSync(file, "utf8") : ""
    return line.match(/^import door (\S+)$/m)?.[1] ?? null
  }

  /** What people enter as server on their next device. */
  server() {
    return this.d.isHosted ? (this.d.hostedAt?.() ?? null) : this.domain()
  }

  show(): Omit<SignInDoor, "key"> {
    return { domain: this.domain(), targets: { lan: this.d.lanUrl, local: LOCAL } }
  }

  async save(domain: string | null) {
    if (this.d.isHosted) throw new Error("This box has an address already.")
    if (domain !== this.domain()) await this.d.apply(domain)
  }

  /** A request for `/.well-known/agentbox?check=`. */
  heard(check: string | undefined, isDoor: boolean) {
    if (check && this.checks.has(check)) this.checks.set(check, isDoor ? "door" : "elsewhere")
  }

  async check(): Promise<DoorCheck> {
    const domain = this.domain()
    if (!domain) throw new Error("Enter a domain first.")
    const answer = (result: DoorCheck["result"], message = TEXTS[result]) => ({ result, message })
    try {
      await (this.d.lookup ?? lookup)(domain)
    } catch {
      return answer("name")
    }
    const check = randomToken()
    this.checks.set(check, null)
    try {
      const url = `https://${domain}/.well-known/agentbox?check=${check}`
      const signal = AbortSignal.timeout(TIMEOUT_MS)
      await (this.d.fetch ?? fetch)(url, { redirect: "manual", signal })
      // Only this box knows the check, so the answer itself does not matter.
      const came = this.checks.get(check)
      if (came === "elsewhere") return answer("other", HOST_LOST)
      return answer(came ? "ok" : "other")
    } catch (err) {
      const { code = "", message } = err as { code?: string; message: string }
      return answer(
        /CERT|SIGNATURE|SSL|TLS/i.test(`${code} ${message}`) ? "certificate" : "unreachable",
      )
    } finally {
      this.checks.delete(check)
    }
  }
}
