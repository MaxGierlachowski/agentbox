import { existsSync } from "node:fs"
import { join } from "node:path"
import { type ExecOptions, exec, execOk } from "../exec"

export const HERMES_BIN = "/usr/local/bin/hermes"

/** argv of an isolated one-shot `hermes chat` (flags of Hermes v1.1.1, see Hermes.chat). */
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

export interface HermesCredential {
  id: string
  type: "api_key" | "oauth"
}

/** Rows of `hermes auth list <provider>`: "#1  label  api_key id=b918df priority=0 manual ←". */
export function parseCredentials(out: string): HermesCredential[] {
  return [...out.matchAll(/^\s*#\d+\s.*\s(api_key|oauth)\s+id=(\S+)\s/gm)].map((m) => ({
    type: m[1] as HermesCredential["type"],
    id: m[2] as string,
  }))
}

/** Rows of `hermes project list`: "* my-app   My app  [1 folder(s)]", the star marks the active one. */
export const projectRows = (out: string) =>
  [...out.matchAll(/^[* ] (\S+) +(.*?) +\[\d+ folder\(s\)\]$/gm)].map((m) => ({
    slug: m[1] as string,
    name: m[2] as string,
  }))

/** Folders of `hermes project show`: "    * /path (label)", the star marks the primary one. */
export const projectFolders = (out: string) =>
  [...out.matchAll(/^ {3} [* ] (\/.*?)(?: \(.*\))?$/gm)].map((m) => m[1] as string)

/**
 * Every Hermes change goes through this adapter (CLI verbs pinned to Hermes v1.1.1; see
 * docs/spikes/S2.md). Secrets are passed on stdin, never in argv.
 */
export class Hermes {
  constructor(readonly home: string) {}

  private env(extra: Record<string, string | undefined> = {}) {
    return { HERMES_HOME: this.home, HOME: join(this.home, ".."), NO_COLOR: "1", ...extra }
  }

  run(args: string[], opts: ExecOptions = {}) {
    return exec([HERMES_BIN, ...args], { ...opts, env: this.env(opts.env) })
  }

  runOk(args: string[], opts: ExecOptions = {}) {
    return execOk([HERMES_BIN, ...args], { ...opts, env: this.env(opts.env) })
  }

  installed() {
    return existsSync(HERMES_BIN)
  }

  /** Agentbox shows it as a project; chats in it work in `folder`. */
  addProject(name: string, folder: string) {
    return this.runOk(["project", "create", "--", name, folder], { timeoutMs: 60_000 })
  }

  /** Several repositories in one project: the first one creates it, `main` is where its chats start. */
  async addToProject(name: string, folder: string, main: boolean) {
    const { stdout } = await this.runOk(["project", "list"], { timeoutMs: 60_000 })
    const slug = projectRows(stdout).find((p) => p.name.toLowerCase() === name.toLowerCase())?.slug
    if (!slug) return this.addProject(name, folder)
    const flags = main ? ["--primary"] : []
    return this.runOk(["project", "add-folder", ...flags, slug, folder], { timeoutMs: 60_000 })
  }

  /** The folder is gone: its project is archived, so its chats stay. */
  async removeProject(folder: string) {
    const list = await this.runOk(["project", "list"], { timeoutMs: 60_000 })
    for (const { slug } of projectRows(list.stdout)) {
      const { stdout } = await this.runOk(["project", "show", slug], { timeoutMs: 60_000 })
      const folders = projectFolders(stdout)
      if (!folders.includes(folder)) continue
      await this.runOk(
        folders.length > 1
          ? ["project", "remove-folder", slug, folder]
          : ["project", "archive", slug],
        { timeoutMs: 60_000 },
      )
    }
  }

  configSet(key: string, value: string) {
    return this.runOk(["config", "set", key, value], { timeoutMs: 60_000 })
  }

  async configGet(key: string) {
    const r = await this.run(["config", "get", key], { timeoutMs: 60_000 })
    return r.code === 0 ? r.stdout.trim() : null
  }

  /** Registers an API key with Hermes' own credential store (key on stdin). */
  authAddApiKey(provider: string, key: string) {
    return this.runOk(["auth", "add", provider, "--type", "api-key"], {
      stdin: `${key}\n`,
      timeoutMs: 60_000,
    })
  }

  /** Credentials of a provider, in the order Hermes tries them. */
  async authList(provider: string) {
    const r = await this.runOk(["auth", "list", provider], { timeoutMs: 60_000 })
    return parseCredentials(r.stdout)
  }

  authRemove(provider: string, id: string) {
    return this.runOk(["auth", "remove", provider, id], { timeoutMs: 60_000 })
  }

  /** Makes a credential the first one Hermes tries. */
  authFirst(provider: string, id: string) {
    return this.runOk(["auth", "priority", provider, id, "0"], { timeoutMs: 60_000 })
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
