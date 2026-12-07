import { readFileSync } from "node:fs"
import { join } from "node:path"
import { agentFs } from "../agent"
import { AGENT_HOME } from "../host/system"
import { artifactDir, releaseArtifacts } from "../release"
import { HermesFiles } from "./config"

const PASEO_HOME = `${AGENT_HOME}/.paseo`
const BRIDGE = "hermes-paseo-bridge"

type Run = (args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>

/** What every Hermes profile on the box gets: the paseo MCP server and the bridge plugin. */
export interface ProfileWiring {
  paseoServer: Record<string, unknown>
  /** Unpacked hermes-paseo-bridge release; null when the box ships none. */
  bridgeDir: string | null
}

/** The wiring for this release, or null when it ships no paseo-mcp. */
export function boxWiring(): ProfileWiring | null {
  const find = (name: string) => releaseArtifacts().find((a) => a.name === name)
  const paseoMcp = find("paseo-mcp")
  if (!paseoMcp) return null
  const bridge = find(BRIDGE)
  return {
    paseoServer: {
      command: "/usr/local/bin/node",
      args: [`${artifactDir(paseoMcp)}/dist/index.js`],
      env: { PASEO_MCP_CONFIG: `${AGENT_HOME}/.config/paseo-mcp/config.json`, PASEO_HOME },
      enabled: true,
    },
    bridgeDir: bridge ? artifactDir(bridge) : null,
  }
}

/** Named profiles: the directories under `<home>/profiles`. */
export function namedProfiles(home: string) {
  return agentFs.dirs(join(home, "profiles"))
}

/** Whether the installed copy (agent side) matches the release file. */
const sameFile = (release: string, installed: string) => {
  const copy = agentFs.read(installed)
  return copy !== null && copy === readFileSync(release, "utf8")
}

/**
 * Wires a named profile like the default one. `hermes profile create` starts from an empty config,
 * so without this a specialist profile could not start Paseo agents, and their updates would not
 * reach it: hermes-paseo-bridge 0.3+ runs once per profile and finds paseo-mcp through its discovery
 * file, so a profile needs only the plugin and the permission to start turns. Returns whether
 * anything changed. `run` is the Hermes CLI as the agent user.
 */
export async function wireProfile(home: string, profile: string, w: ProfileWiring, run: Run) {
  const files = new HermesFiles(join(home, "profiles", profile))
  let changed = false
  if (JSON.stringify(files.mcpServers().paseo) !== JSON.stringify(w.paseoServer)) {
    await files.setMcpServer("paseo", w.paseoServer)
    changed = true
  }
  if (!w.bridgeDir) return changed

  const dest = join(files.home, "plugins", BRIDGE)
  if (!sameFile(join(w.bridgeDir, "plugin.yaml"), join(dest, "plugin.yaml"))) {
    await agentFs.copyDir(w.bridgeDir, dest)
    changed = true
  }
  const plugins = (await run(["-p", profile, "plugins", "list", "--plain", "--no-bundled"])).stdout
  if (!new RegExp(`^enabled\\s.*\\s${BRIDGE}\\s*$`, "m").test(plugins)) {
    const r = await run(["-p", profile, "plugins", "enable", BRIDGE])
    if (r.code !== 0)
      throw new Error(`[${profile}] could not enable ${BRIDGE}: ${(r.stderr || r.stdout).trim()}`)
    changed = true
  }
  const allowed = ["plugins", "entries", BRIDGE, "allow_gateway_injection"]
  const config = files.readConfig() as { plugins?: { entries?: Record<string, unknown> } }
  const entry = config.plugins?.entries?.[BRIDGE] as { allow_gateway_injection?: boolean }
  if (entry?.allow_gateway_injection !== true) {
    await files.updateConfig((doc) => doc.setIn(allowed, true))
    changed = true
  }
  return changed
}
