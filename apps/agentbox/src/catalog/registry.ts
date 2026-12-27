import type { CatalogEnvVar, CatalogItem, McpInstall } from "@workspace/contract"
import { shortHash } from "./skill-repos"

const REGISTRY = "https://registry.modelcontextprotocol.io/v0.1/servers"

interface Input {
  name: string
  description?: string
  value?: string
  isRequired?: boolean
  isSecret?: boolean
}

export interface RegistryServer {
  name: string
  title?: string
  description?: string
  version?: string
  repository?: { url?: string }
  websiteUrl?: string
  remotes?: { type: string; url: string; headers?: Input[] }[]
  packages?: {
    registryType: string
    identifier: string
    version?: string
    transport?: { type: string }
    environmentVariables?: Input[]
    packageArguments?: Input[]
  }[]
}

/** `com.figma.mcp/mcp` → figma.com, `io.github.acme/notes` → github.com/acme. */
export function publisherOf(name: string) {
  const parts = (name.split("/")[0] ?? "").split(".")
  if (parts[0] === "io" && parts[1] === "github") return `github.com/${parts.slice(2).join(".")}`
  return parts.length > 1 ? `${parts[1]}.${parts[0]}` : name
}

const envVar = (i: Input, name = i.name): CatalogEnvVar => ({
  name,
  secret: i.isSecret !== false,
  required: i.isRequired === true,
  ...(i.description && { description: i.description }),
})

/** What would run, with the exact version. Null: nothing this box can start on its own. */
function installOf(
  s: RegistryServer,
): { mcp: McpInstall; env: CatalogEnvVar[]; requires: string[] } | null {
  const remote = s.remotes?.find((r) => r.type === "streamable-http")
  if (remote && /^https:\/\/[^{]+$/.test(remote.url)) {
    const headers: Record<string, string> = {}
    const env: CatalogEnvVar[] = []
    for (const h of remote.headers ?? []) {
      const key = h.name.toUpperCase().replace(/[^A-Z0-9]+/g, "_")
      const placeholder = h.value?.match(/\{[^}]+\}/)?.[0]
      headers[h.name] = placeholder
        ? (h.value ?? "").replace(placeholder, `\${${key}}`)
        : (h.value ?? `\${${key}}`)
      if (placeholder || !h.value) env.push(envVar(h, key))
    }
    const mcp: McpInstall = { transport: "http", url: remote.url }
    return { mcp: env.length ? { ...mcp, headers } : mcp, env, requires: [] }
  }
  for (const p of s.packages ?? []) {
    const stdio = !p.transport || p.transport.type === "stdio"
    // Without a fixed version every start could run other code.
    const pinned = /^\d[\w.+-]*$/.test(p.version ?? "")
    const plain = /^[@\w][\w./-]*$/.test(p.identifier)
    if (!stdio || !pinned || !plain || p.packageArguments?.some((a) => a.isRequired)) continue
    const env = (p.environmentVariables ?? [])
      .filter((v) => /^[A-Za-z_]\w*$/.test(v.name))
      .map((v) => envVar(v))
    if (p.registryType === "npm") {
      const args = ["-y", `${p.identifier}@${p.version}`]
      return { mcp: { transport: "stdio", command: "npx", args }, env, requires: [] }
    }
    if (p.registryType === "pypi") {
      const args = [`${p.identifier}==${p.version}`]
      return { mcp: { transport: "stdio", command: "uvx", args }, env, requires: ["cli.uv"] }
    }
  }
  return null
}

/** Maps an MCP Registry entry to a catalog item we can install, or null. */
export function registryItem(s: RegistryServer): CatalogItem | null {
  const found = installOf(s)
  if (!found) return null
  const last = s.name.split("/").pop() ?? s.name
  const name = s.title?.trim() || last
  // Short: Claude Code puts it in front of every tool name, which has a limit.
  const slug = last
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 20)
  const homepage = [s.websiteUrl, s.repository?.url].find((u) => u && /^https?:\/\//.test(u))
  return {
    id: `mcp.r-${slug}-${shortHash(s.name)}`,
    kind: "mcp",
    name,
    summary: (s.description?.trim() || name).slice(0, 200),
    source: ["mcp-registry"],
    tier: "T3",
    licence: "unknown",
    roles: [],
    install: { mcp: found.mcp },
    auth: { type: found.env.some((e) => e.secret && e.required) ? "api_key" : "none" },
    env: found.env,
    targets: ["hermes", "paseo"],
    pinned_version: s.version ?? null,
    ...(homepage && { homepage }),
    requires: found.requires,
    tags: ["registry"],
    publisher: publisherOf(s.name),
  }
}

/** The newest version of every entry that fits. Throws when the registry does not answer. */
export async function searchRegistry(q: string): Promise<CatalogItem[]> {
  const query = new URLSearchParams({ search: q, limit: "40", version: "latest" })
  const res = await fetch(`${REGISTRY}?${query}`, { signal: AbortSignal.timeout(6000) })
  if (!res.ok) throw new Error(`registry answered ${res.status}`)
  const { servers = [] } = (await res.json()) as { servers?: { server: RegistryServer }[] }
  return servers.flatMap(({ server }) => registryItem(server) ?? [])
}
