import { existsSync } from "node:fs"
import { join } from "node:path"
import { agentExec, agentExecOk } from "../agent"
import type { ExecOptions } from "../exec"

export const HERMES_BIN = "/usr/local/bin/hermes"
/** Label of the API keys agentbox puts into Hermes' credential pool. */
const API_KEY_LABEL = "agentbox"

/** argv of an isolated one-shot `hermes chat` (flags of Hermes v0.23.4, see Hermes.chat). */
export function chatArgs(prompt: string, profile?: string) {
  return [
    ...(profile ? ["-p", profile] : []),
    "chat",
    "-Q",
    "--ignore-rules",
    "--max-turns",
    "1",
    "--source",
    "tool",
    "-q",
    prompt,
  ]
}

/**
 * Every Hermes change goes through this adapter (CLI verbs pinned to Hermes v0.23.4; see
 * docs/spikes/S2.md). Secrets are passed on stdin, never in argv. Hermes runs as the agent user.
 */
export class Hermes {
  constructor(readonly home: string) {}

  private env(extra: Record<string, string | undefined> = {}) {
    return { HERMES_HOME: this.home, HOME: join(this.home, ".."), NO_COLOR: "1", ...extra }
  }

  run(args: string[], opts: ExecOptions = {}) {
    return agentExec([HERMES_BIN, ...args], { ...opts, env: this.env(opts.env) })
  }

  runOk(args: string[], opts: ExecOptions = {}) {
    return agentExecOk([HERMES_BIN, ...args], { ...opts, env: this.env(opts.env) })
  }

  installed() {
    return existsSync(HERMES_BIN)
  }

  configSet(key: string, value: string) {
    return this.runOk(["config", "set", key, value], { timeoutMs: 60_000 })
  }

  async configGet(key: string) {
    const r = await this.run(["config", "get", key], { timeoutMs: 60_000 })
    return r.code === 0 ? r.stdout.trim() : null
  }

  /**
   * Puts the box's API key for a provider into Hermes' credential pool (key on stdin), replacing
   * the previous one; null only removes it. The fixed label finds it again.
   */
  async authSetApiKey(provider: string, key: string | null) {
    await this.run(["auth", "remove", provider, API_KEY_LABEL], { timeoutMs: 60_000 })
    if (key === null) return
    await this.runOk(["auth", "add", provider, "--type", "api-key", "--label", API_KEY_LABEL], {
      stdin: `${key}\n`,
      timeoutMs: 60_000,
    })
  }

  async mcpList() {
    const r = await this.run(["mcp", "list"], { timeoutMs: 60_000 })
    return r.stdout
  }

  mcpAddHttp(name: string, url: string, auth?: "oauth" | "header") {
    return this.runOk(["mcp", "add", name, "--url", url, ...(auth ? ["--auth", auth] : [])], {
      timeoutMs: 120_000,
    })
  }

  mcpRemove(name: string) {
    return this.run(["mcp", "remove", name], { timeoutMs: 60_000 })
  }

  profileCreate(slug: string) {
    return this.runOk(["profile", "create", slug, "--no-alias"], { timeoutMs: 120_000 })
  }

  profileDelete(slug: string) {
    return this.run(["profile", "delete", slug, "--yes"], { timeoutMs: 60_000 })
  }

  pluginsEnable(id: string) {
    return this.runOk(["plugins", "enable", id], { timeoutMs: 60_000 })
  }

  /**
   * One-shot prompt for the box itself (READY check, profile drafts); returns the reply text.
   * Isolated from the user's Hermes persona (agentbox #34): no SOUL.md, AGENTS.md, memory or
   * preloaded skills (`--ignore-rules`), one model turn (`--max-turns 1`, no tool loop), quiet output,
   * and source "tool", so these runs never show up as chats on the board. The user's model and
   * provider settings (config.yaml) still apply.
   */
  async chat(prompt: string, opts: { profile?: string; timeoutMs?: number } = {}) {
    const r = await this.runOk(chatArgs(prompt, opts.profile), {
      timeoutMs: opts.timeoutMs ?? 180_000,
    })
    return r.stdout.trim()
  }

  profileDir(slug: string | null) {
    return slug ? join(this.home, "profiles", slug) : this.home
  }
}
