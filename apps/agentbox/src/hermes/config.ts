import { join } from "node:path"
import { parseDocument } from "yaml"
import { agentFs } from "../agent"

/**
 * Direct edits of Hermes' config.yaml and .env for things the CLI can't express without
 * putting secrets in argv (MCP headers/env). Comments and unknown keys survive.
 * Hermes resolves `${NAME}` in config.yaml from HERMES_HOME/.env. Files are read and written as
 * the agent user (they live in its home).
 */
export class HermesFiles {
  constructor(readonly home: string) {}

  get configPath() {
    return join(this.home, "config.yaml")
  }

  get envPath() {
    return join(this.home, ".env")
  }

  async updateConfig(fn: (doc: ReturnType<typeof parseDocument>) => void) {
    const text = agentFs.read(this.configPath) ?? ""
    const doc = parseDocument(text.trim() ? text : "{}\n")
    fn(doc)
    await agentFs.write(this.configPath, doc.toString(), 0o600)
  }

  readConfig(): Record<string, unknown> {
    const text = agentFs.read(this.configPath)
    if (text === null) return {}
    return (parseDocument(text).toJS() ?? {}) as Record<string, unknown>
  }

  mcpServers(): Record<string, Record<string, unknown>> {
    return (this.readConfig().mcp_servers ?? {}) as Record<string, Record<string, unknown>>
  }

  async setMcpServer(name: string, server: Record<string, unknown>) {
    await this.updateConfig((doc) => doc.setIn(["mcp_servers", name], doc.createNode(server)))
  }

  async removeMcpServer(name: string) {
    await this.updateConfig((doc) => {
      if (doc.hasIn(["mcp_servers", name])) doc.deleteIn(["mcp_servers", name])
    })
  }

  /** One value from .env (unquoted), or null. */
  env(key: string): string | null {
    for (const line of (agentFs.read(this.envPath) ?? "").split("\n")) {
      const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/)
      if (m?.[1] !== key) continue
      const raw = (m[2] ?? "").trim()
      return raw.replace(/^(["'])(.*)\1$/, "$2")
    }
    return null
  }

  /** Sets KEY=value lines in .env (0600), keeping everything else; null removes the key. */
  async setEnv(values: Record<string, string | null>) {
    const text = agentFs.read(this.envPath)
    const lines = text === null ? [] : text.split("\n")
    const keys = new Set(Object.keys(values))
    const kept = lines.filter((l) => {
      const k = l.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/)?.[1]
      return !(k && keys.has(k))
    })
    while (kept.length && kept.at(-1) === "") kept.pop()
    for (const [k, v] of Object.entries(values)) if (v !== null) kept.push(`${k}=${quoteEnv(v)}`)
    await agentFs.write(this.envPath, `${kept.join("\n")}\n`, 0o600)
  }
}

export function quoteEnv(v: string) {
  if (/^[A-Za-z0-9_./:@+-]*$/.test(v)) return v
  return `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\$/g, "\\$")}"`
}
