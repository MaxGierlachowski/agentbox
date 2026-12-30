import { existsSync, readdirSync, readFileSync } from "node:fs"
import { cp, mkdir, rm } from "node:fs/promises"
import { dirname, join } from "node:path"
import { isMap, parseDocument } from "yaml"
import { CDP_URL } from "../browser/service"
import { writeFileAtomic } from "../fs"
import { SVC_HOME } from "../host/system"
import { log } from "../log"
import { artifactDir, releaseArtifacts } from "../release"
import { HermesFiles } from "./config"

const PASEO_HOME = `${SVC_HOME}/.paseo`
const BRIDGE = "hermes-paseo-bridge"
/** Ace's helper in the background (made by agentbox-ui): not an assistant anybody talks to. */
const BACKGROUND = "default-ace"
/** Answers other boxes (made by agentbox-ui). It has to stay empty: what it knows could leave the box. */
const FOR_BOXES = "default-boxes"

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

/** The assistants next to Ace. */
export const assistants = (home: string) =>
  namedProfiles(home).filter((p) => p !== BACKGROUND && p !== FOR_BOXES)

export const profileHome = (home: string, profile: string) => join(home, "profiles", profile)

export interface ProfileModel {
  provider: string
  model: string
}

/** What a profile thinks with, or null when nothing is set. */
export function modelOf(profileDir: string): ProfileModel | null {
  const { model } = new HermesFiles(profileDir).readConfig() as {
    model?: { provider?: string; default?: string }
  }
  return model?.default ? { provider: model.provider ?? "", model: model.default } : null
}

export const sameModel = (a: ProfileModel | null, b: ProfileModel | null) =>
  a?.provider === b?.provider && a?.model === b?.model

/**
 * Gives every other profile the login and the model of Ace. An assistant that was given its own model
 * keeps it: that is any model but the current one of Ace and `before`, the one all got the last time.
 * Ace in the background is Ace, so he always gets it.
 * `gone` names a provider that has no key any more; nobody keeps a model of it.
 */
export async function shareModel(home: string, before: ProfileModel | null, gone?: string) {
  const ace = new HermesFiles(home)
  const model = modelOf(home)
  const login = ace.env("CLAUDE_CONFIG_DIR") ?? ""
  for (const name of namedProfiles(home)) {
    const files = new HermesFiles(profileHome(home, name))
    if ((files.env("CLAUDE_CONFIG_DIR") ?? "") !== login)
      await files.setEnv({ CLAUDE_CONFIG_DIR: login })
    const own = modelOf(files.home)
    const follows = name === BACKGROUND || !own || sameModel(own, before) || own.provider === gone
    if (!model || !follows || sameModel(own, model)) continue
    await files.updateConfig((doc) => doc.set("model", doc.createNode(ace.readConfig().model)))
  }
  return model
}

/** The name and description that every list shows. Returns whether anything changed. */
export async function describeProfile(dir: string, display_name: string, description: string) {
  const file = join(dir, "profile.yaml")
  const doc = parseDocument(existsSync(file) ? readFileSync(file, "utf8") : "{}")
  if (!isMap(doc.contents)) return false
  if (doc.get("display_name") === display_name && doc.get("description") === description)
    return false
  doc.set("display_name", display_name)
  doc.set("description", description)
  doc.contents.flow = false
  await writeFileAtomic(file, doc.toString(), 0o600)
  return true
}

export function descriptionOf(dir: string): { name?: string; purpose?: string } {
  const file = join(dir, "profile.yaml")
  if (!existsSync(file)) return {}
  const meta = parseDocument(readFileSync(file, "utf8")).toJS() ?? {}
  return { name: meta.display_name, purpose: meta.description }
}

/**
 * A new assistant starts with the connectors of Ace and the values they need. Not the ones with a
 * sign in of their own: two copies of such a login would sign each other out.
 */
export async function giveConnectors(home: string, profile: string) {
  const ace = new HermesFiles(home)
  const files = new HermesFiles(profileHome(home, profile))
  const has = files.mcpServers()
  for (const [name, server] of Object.entries(ace.mcpServers())) {
    if (has[name] || name === "agentbox-ui" || server.auth === "oauth" || server.enabled === false)
      continue
    const env: Record<string, string> = {}
    for (const [, key] of JSON.stringify(server).matchAll(/\$\{(\w+)\}/g)) {
      const value = key && ace.env(key)
      if (value) env[key] = value
    }
    if (Object.keys(env).length) await files.setEnv(env)
    await files.setMcpServer(name, server)
  }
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
  if (profile === FOR_BOXES) return false
  const files = new HermesFiles(profileHome(home, profile))
  if (profile === BACKGROUND) return quietBridge(files)
  let changed = await files.setValues([["browser.cdp_url", CDP_URL]])
  // The skills of Ace. An own list, also an empty one, stays.
  const { skills } = files.readConfig() as { skills?: { external_dirs?: unknown } | null }
  if (skills?.external_dirs === undefined) {
    await files.updateConfig((doc) =>
      doc.set("skills", doc.createNode({ ...skills, external_dirs: [join(home, "skills")] })),
    )
    changed = true
  }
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
    await enableBridge(profile, run)
    changed = true
  }
  const allowed = ["plugins", "entries", BRIDGE, "allow_gateway_injection"]
  const config = files.readConfig() as { plugins?: { entries?: Record<string, unknown> } }
  const entry = config.plugins?.entries?.[BRIDGE] as {
    allow_gateway_injection?: boolean
    settings?: object
  }
  if (entry?.allow_gateway_injection !== true) {
    await files.updateConfig((doc) => doc.setIn(allowed, true))
    changed = true
  }
  // Copied from Ace: two bridges cannot listen on one port, and this one needs none.
  if (entry?.settings) {
    await files.updateConfig((doc) => doc.deleteIn(["plugins", "entries", BRIDGE, "settings"]))
    changed = true
  }
  return changed
}

/** Right after a profile is created Hermes sets it up as well, and the two can get in each other's way. */
async function enableBridge(profile: string, run: Run, attempts = 3) {
  for (let attempt = 1; ; attempt++) {
    const r = await run(["-p", profile, "plugins", "enable", BRIDGE])
    if (r.code === 0) return
    // The last line of a traceback is the one that says what happened.
    const reason = (r.stderr || r.stdout).trim().split("\n").at(-1)
    if (attempt === attempts) throw new Error(`[${profile}] could not enable ${BRIDGE}: ${reason}`)
    log.warn({ profile, attempt, reason }, "could not enable the bridge, trying again")
  }
}

/** The helper starts no coding agents, and its copy of the bridge would take the port of Ace. */
async function quietBridge(files: HermesFiles) {
  const { plugins } = files.readConfig() as { plugins?: { enabled?: string[] } }
  if (!plugins?.enabled?.includes(BRIDGE)) return false
  await files.updateConfig((doc) => {
    doc.setIn(
      ["plugins", "enabled"],
      plugins.enabled?.filter((name) => name !== BRIDGE),
    )
  })
  return true
}
