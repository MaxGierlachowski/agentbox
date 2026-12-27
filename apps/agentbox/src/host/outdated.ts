import { existsSync, readFileSync } from "node:fs"
import { exec } from "../exec"
import { restartWhenIdle } from "./idle-restart"
import { systemctl } from "./system"

const HERMES = "agentbox-hermes.service"
/** The service itself comes last: its restart ends the caller of this. */
const UNITS = [
  "agentbox-caddy.service",
  "agentbox-iroh.service",
  "agentbox-kasmvnc.service",
  "agentbox-chrome.service",
  "agentbox-paseo.service",
  HERMES,
  "agentbox-hermes-ui.service",
  "agentbox-config.service",
]

/** Does a process still run code from files that an update has replaced? Reads `/proc/<pid>/maps`. */
export const usesReplacedFiles = (maps: string) =>
  maps.split("\n").some((line) => / r-xp .* \/(usr|opt)\/.* \(deleted\)$/.test(line))

const mapsOf = (pid: string) => {
  const file = `/proc/${pid}/maps`
  return existsSync(file) ? readFileSync(file, "utf8") : ""
}

/** The processes of a unit. Coding agents live on in the one of Paseo, so its main one counts there. */
async function processes(unit: string) {
  const r = await exec(["systemctl", "show", "--property=MainPID", "--value", unit])
  const main = r.stdout.trim()
  if (main === "0") return []
  if (unit !== "agentbox-kasmvnc.service") return [main]
  const group = `/sys/fs/cgroup/system.slice/${unit}/cgroup.procs`
  return existsSync(group) ? readFileSync(group, "utf8").trim().split("\n") : [main]
}

/**
 * Ubuntu's updates leave our services alone (see base.sh), so this is how they get the new libraries.
 * The caller makes sure that nothing works on the box.
 */
export async function restartOutdated() {
  const restarted: string[] = []
  for (const unit of UNITS) {
    if (!(await processes(unit)).some((pid) => usesReplacedFiles(mapsOf(pid)))) continue
    console.log(`restarting ${unit}`)
    if (unit === HERMES) await restartWhenIdle(unit)
    else await systemctl("restart", unit)
    restarted.push(unit)
  }
  return restarted
}
