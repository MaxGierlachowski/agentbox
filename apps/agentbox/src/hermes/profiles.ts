import { existsSync, readdirSync, readFileSync } from "node:fs"
import { cp, mkdir, rm } from "node:fs/promises"
import { dirname, join } from "node:path"
import { SVC_HOME } from "../host/system"
import { artifactDir, releaseArtifacts } from "../release"
import { HermesFiles } from "./config"

const PASEO_HOME = `${SVC_HOME}/.paseo`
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
      env: { PASEO_MCP_CONFIG: `${SVC_HOME}/.config/paseo-mcp/config.json`, PASEO_HOME },
      enabled: true,
    },
    bridgeDir: bridge ? artifactDir(bridge) : null,
  }
}

/** Named profiles: the directories under `<home>/profiles`. Hermes marks deleted ones in `.deleted`. */
export function namedProfiles(home: string) {
  const dir = join(home, "profiles")
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith("."))
    .map((e) => e.name)
    .filter((name) => !existsSync(join(dir, ".deleted", name)))
}

/**
 * The clock of Ace and the other assistants. A hosted box runs in UTC, so without it "every day at 8"
 * comes at the wrong hour. Returns whether anything changed; Hermes reads it at its start.
 */
export async function setTimezone(home: string, timezone: string) {
  let changed = false
  for (const dir of [home, ...namedProfiles(home).map((name) => join(home, "profiles", name))])
    if (await new HermesFiles(dir).setValues([["timezone", timezone]])) changed = true
  return changed
}

const sameFile = (a: string, b: string) =>
  existsSync(a) && existsSync(b) && readFileSync(a, "utf8") === readFileSync(b, "utf8")

/**
 * Wires a named profile like the default one. `hermes profile create` starts from an empty config,
 * so without this a specialist profile could not start Paseo agents, and their updates would not
 * reach it: hermes-paseo-bridge 0.3+ runs once per profile and finds paseo-mcp through its discovery
 * file, so a profile needs only the plugin and the permission to start turns. Returns whether
 * anything changed. `run` is the Hermes CLI as the service user.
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
    await rm(dest, { recursive: true, force: true })
    await mkdir(dirname(dest), { recursive: true })
    await cp(w.bridgeDir, dest, { recursive: true })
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
