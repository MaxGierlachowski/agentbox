import type { LoginFlow } from "@workspace/contract"
import { exec } from "../exec"
import type { FlowRegistry } from "../flows/flows"
import { claudeMcpParser } from "../flows/parsers"
import type { Status } from "../mcp/connectors"

/** Where Claude Code runs for the coding agents. */
interface Home {
  /** The account's, as the owner knows it. */
  name: string
  /** Null: Claude Code's own place, for agents without an account. */
  dir: string | null
}

/**
 * Sign ins at services that let Claude Code in, but no app they do not know (Figma). Claude Code does
 * them itself, once in every account of the coding agents, and keeps the tokens there.
 */
export class AgentLogins {
  constructor(
    private readonly d: {
      flows: FlowRegistry
      home: string
      homes: () => Home[]
      onSignedIn: (name: string) => Promise<void> | void
      /** Replaced in tests. */
      bin?: string
    },
  ) {}

  private get bin() {
    return this.d.bin ?? "/usr/local/bin/claude"
  }

  private env = (home: Home) => ({
    HOME: this.d.home,
    CLAUDE_CONFIG_DIR: home.dir ?? undefined,
    DISABLE_AUTOUPDATER: "1",
  })

  private async stateIn(home: Home, name: string) {
    const { stdout } = await exec([this.bin, "mcp", "get", name], {
      cwd: this.d.home,
      env: this.env(home),
      timeoutMs: 60_000,
    })
    const status = stdout.match(/^\s*Status: (.*)$/m)?.[1]
    // Not there yet: it comes with the next sync.
    if (!status || /Needs authentication/.test(status)) return { state: "login" as const }
    if (/^\S+ Connected/.test(status)) return { state: "connected" as const }
    return { state: "error" as const, issue: stdout.match(/^\s*Issue: (.*)$/m)?.[1] ?? status }
  }

  /** Connected once every account is. `message` names the account that still has to sign in. */
  async state(name: string): Promise<Omit<Status, "at">> {
    const homes = this.d.homes()
    for (const home of homes) {
      const { state, issue } = await this.stateIn(home, name)
      if (state === "error") return { state, message: issue.slice(0, 300), tools: [] }
      if (state === "login")
        return { state, message: homes.length > 1 ? home.name : null, tools: [] }
    }
    return { state: "connected", message: null, tools: [] }
  }

  /** The service sends the owner back to Claude Code on this machine, so `url` is for the box's browser. */
  async start(name: string): Promise<LoginFlow> {
    const homes = this.d.homes()
    let home = homes[0] as Home
    for (const other of homes)
      if ((await this.stateIn(other, name)).state === "login") {
        home = other
        break
      }
    const { flowId } = this.d.flows.start(
      [this.bin, "mcp", "login", name, "--no-browser"],
      claudeMcpParser,
      { cwd: this.d.home, env: this.env(home), onDone: () => this.d.onSignedIn(name) },
    )
    return this.d.flows.settleUntil(flowId, (f) => Boolean(f.url) || f.state === "error", 20_000)
  }

  async signOut(name: string) {
    for (const home of this.d.homes())
      await exec([this.bin, "mcp", "logout", name], {
        cwd: this.d.home,
        env: this.env(home),
        timeoutMs: 30_000,
      })
  }
}
