import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DoorDomain, Relay } from "@workspace/contract"
import { writeFileAtomic } from "@workspace/infra/fs"
import { COMPONENTS, SCRIPTS } from "@workspace/providers"
import { loadConfig } from "../config"
import { exec } from "../exec"
import { RELAY_ENV, renderRelayEnv } from "../relay/env"
import { doorLine } from "../signin/door"
import { clearUpdateStage, UPDATE_UNIT, updateCommand } from "../system/update"
import { writeClaudePolicy } from "./claude-policy"
import { restartWhenIdle } from "./idle-restart"
import { restartOutdated } from "./outdated"
import { debArch, HOST_LOCK } from "./system"

/** Units the service may restart through sudo (`agentbox host apply restart <id>`). */
const RESTARTABLE: Record<string, string> = {
  hermes: "agentbox-hermes.service",
  "hermes-ui": "agentbox-hermes-ui.service",
  paseo: "agentbox-paseo.service",
  chrome: "agentbox-chrome.service",
  kasmvnc: "agentbox-kasmvnc.service",
  caddy: "agentbox-caddy.service",
  iroh: "agentbox-iroh.service",
}

/** Caddy imports it into its listeners, see `(door)` in the Caddyfile. */
const DOOR_FILE = "/etc/agentbox/door.caddy"

async function runScript(name: keyof typeof SCRIPTS, args: string[]) {
  const dir = await mkdtemp(join(tmpdir(), "agentbox-apply-"))
  try {
    const file = join(dir, `${name}.sh`)
    await writeFile(file, SCRIPTS[name], { mode: 0o700 })
    // One host change at a time (apt/dpkg can't run twice); `agentbox up` takes the same lock.
    const r = await exec(["flock", "-w", "1800", HOST_LOCK, "bash", file, ...args], {
      env: { DEBIAN_FRONTEND: "noninteractive" },
      timeoutMs: 20 * 60_000,
      onLine: (l) => console.log(l),
    })
    if (r.code !== 0) throw new Error(`${name} ${args.join(" ")} failed (exit ${r.code})`)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/**
 * Root-only actions with fixed ids (the sudoers rule allows exactly this command). Nothing here
 * accepts free-form commands, paths or URLs.
 */
export async function hostApplyAction(action: string, target: string) {
  if (process.getuid?.() !== 0) throw new Error("host apply must run as root (through sudo)")
  if (action === "restart") {
    const unit = RESTARTABLE[target]
    if (!unit) throw new Error(`Unknown unit "${target}"`)
    const r = await exec(["systemctl", "restart", unit], { timeoutMs: 120_000 })
    if (r.code !== 0) throw new Error(`restart ${unit} failed: ${r.stderr.trim()}`)
    console.log(`restarted ${unit}`)
    return
  }
  if (action === "relay") {
    // Its access key must not show up in the process list, so it comes on stdin.
    const next = renderRelayEnv(Relay.nullable().parse(await Bun.stdin.json()))
    const file = Bun.file(RELAY_ENV)
    const current = (await file.exists()) ? await file.text() : renderRelayEnv(null)
    if (current === next) return
    await writeFileAtomic(RELAY_ENV, next, 0o600)
    return hostApplyAction("restart", "iroh")
  }
  if (action === "reload") {
    // Ends the open websockets (the box's browser), so that everybody has to ask for it again.
    if (target !== "caddy") throw new Error(`Unknown unit "${target}"`)
    const r = await exec(["systemctl", "reload", "agentbox-caddy.service"], { timeoutMs: 30_000 })
    if (r.code !== 0) throw new Error(`reload caddy failed: ${r.stderr.trim()}`)
    console.log("reloaded agentbox-caddy.service")
    return
  }
  if (action === "door") {
    // Becomes a line of Caddy's config, so nothing but a host name may pass.
    const domain = target === "off" ? null : DoorDomain.parse(target)
    if (domain) await writeFileAtomic(DOOR_FILE, doorLine(domain), 0o644)
    else await rm(DOOR_FILE, { force: true })
    await hostApplyAction("reload", "caddy")
    return
  }
  if (action === "restart-idle") {
    // Only Hermes understands the signal.
    if (target !== "hermes") throw new Error(`Unknown unit "${target}"`)
    await restartWhenIdle("agentbox-hermes.service")
    console.log("restarted agentbox-hermes.service")
    return
  }
  if (action === "claude-rules") {
    // Repeats the owner's list for every Claude Code on the box; nothing to choose here.
    const changed = await writeClaudePolicy(loadConfig("production"))
    console.log(changed ? "claude rules written" : "claude rules unchanged")
    return
  }
  if (action === "restart-outdated") {
    await restartOutdated()
    return
  }
  if (action === "cli") {
    const ids = target.split(",")
    const bad = ids.find((id) => !/^cli\.[a-z0-9-]+$/.test(id))
    if (bad !== undefined) throw new Error(`Invalid CLI plan "${bad}"`)
    for (const name of ["gh", "glab"] as const) {
      if (!ids.includes(`cli.${name}`)) continue
      const c = COMPONENTS[name]
      const arch = debArch()
      await runScript("deb", [name, c.version, c.url(arch), c.sha256[arch]])
    }
    const plans = ids.filter((id) => id !== "cli.gh" && id !== "cli.glab")
    if (plans.length) await runScript("cli", plans)
    return
  }
  if (action === "update") {
    const argv = updateCommand(target)
    // A failed earlier run keeps the unit name taken until it is reset.
    await exec(["systemctl", "reset-failed", UPDATE_UNIT], { timeoutMs: 10_000 })
    await clearUpdateStage()
    const r = await exec(argv, { timeoutMs: 30_000 })
    if (r.code !== 0) throw new Error(`starting the update failed: ${r.stderr.trim()}`)
    console.log(`update to ${target} started (journalctl -u ${UPDATE_UNIT})`)
    return
  }
  throw new Error(
    `Unknown action "${action}" (restart | reload | door | relay | restart-idle | restart-outdated | claude-rules | cli | update)`,
  )
}
