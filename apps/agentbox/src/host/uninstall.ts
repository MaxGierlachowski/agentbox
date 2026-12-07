import { existsSync } from "node:fs"
import { rm } from "node:fs/promises"
import { UNITS } from "@workspace/providers"
import pc from "picocolors"
import { AGENT_USER } from "../agent"
import { exec } from "../exec"
import { HOST_LOCK, SVC_USER } from "./system"

/** Data that stays unless --purge: database, secrets, config, TLS, the agents' home. */
export const DATA_DIRS = ["/var/lib/agentbox", "/etc/agentbox", "/home/agentbox"]

/** Commands and wrappers `agentbox up` puts in /usr/local/bin (apt packages stay installed). */
const BINARIES = [
  "agentbox",
  "agentbox-chrome",
  "caddy",
  "claude",
  "hermes",
  "iroh-gateway",
  "node",
  "npm",
  "npx",
  "paseo",
  "paseo-claude-accounts",
  "uv",
  "uvx",
].map((b) => `/usr/local/bin/${b}`)

/** What `agentbox uninstall` removes, in order. Users go last: the firewall rules name them. */
export function uninstallPlan(purge: boolean) {
  return {
    units: Object.keys(UNITS),
    files: [
      ...Object.keys(UNITS).map((u) => `/etc/systemd/system/${u}`),
      "/etc/sudoers.d/agentbox",
      // Caddy's config and state; the secrets in /etc/agentbox stay for a reinstall.
      "/etc/agentbox/Caddyfile",
      "/etc/agentbox/env/caddy.env",
      "/var/lib/agentbox/caddy",
      // Install state: a reinstall checks every component again.
      "/var/lib/agentbox/up-state.json",
      "/run/agentbox",
      HOST_LOCK,
      ...BINARIES,
      "/usr/local/lib/agentbox",
      "/opt/agentbox",
      ...(purge ? DATA_DIRS : []),
    ],
    users: ["agentbox-edge", AGENT_USER, SVC_USER],
  }
}

const run = (argv: string[]) => exec(argv, { timeoutMs: 120_000 })

/** Kills what is left of a user (Paseo's agents outlive their unit) and waits until it is gone. */
export async function killUser(user: string) {
  await run(["pkill", "-KILL", "-u", user])
  for (let i = 0; i < 50 && (await run(["pgrep", "-u", user])).code === 0; i++) await Bun.sleep(100)
}

export async function uninstall(opts: { purge: boolean; yes: boolean }) {
  if (process.getuid?.() !== 0) throw new Error("Run as root: sudo agentbox uninstall")
  const plan = uninstallPlan(opts.purge)
  console.log(
    `\n${pc.bold("agentbox uninstall")} stops and removes the services, users, Caddy config and binaries.`,
  )
  console.log(
    opts.purge
      ? pc.red(`  --purge also deletes all data: ${DATA_DIRS.join(", ")}`)
      : `  Data stays in ${DATA_DIRS.join(", ")} (delete it with --purge).`,
  )
  if (!opts.yes) {
    const answer = prompt("Type yes to continue:")
    if (answer?.trim().toLowerCase() !== "yes") throw new Error("Cancelled, nothing changed")
  }
  const step = async (label: string, fn: () => Promise<unknown>) => {
    await fn()
    console.log(`  ${pc.green("✔")} ${label}`)
  }
  await step("Services stopped and disabled", async () => {
    await run(["systemctl", "disable", "--now", ...plan.units])
    await run(["systemctl", "stop", ...plan.units])
  })
  await step("Firewall rules removed", async () => {
    const fw = "/usr/local/lib/agentbox/firewall.sh"
    if (existsSync(fw)) await run(["bash", fw, "remove"])
  })
  await step("Processes of the agentbox users ended", async () => {
    for (const user of plan.users) await killUser(user)
  })
  await step(opts.purge ? "Files and data removed" : "Files removed", async () => {
    for (const path of plan.files) await rm(path, { recursive: true, force: true })
    await run(["systemctl", "daemon-reload"])
    await run(["systemctl", "reset-failed"])
  })
  await step("Users removed", async () => {
    for (const user of plan.users) {
      if ((await run(["id", user])).code !== 0) continue
      const r = await run(["userdel", user])
      if (r.code !== 0) throw new Error(`userdel ${user}: ${r.stderr.trim()}`)
    }
    // A user group survives userdel while another user still lists it (agentbox-edge in agentbox).
    for (const group of plan.users)
      if ((await run(["getent", "group", group])).code === 0) await run(["groupdel", group])
  })
  console.log(
    `\n${pc.green("✔")} agentbox is removed.${opts.purge ? "" : " Reinstall with the installer and `agentbox up`; it picks up the kept data."}`,
  )
  console.log(
    pc.dim(
      "  apt packages it installed stay (KasmVNC, Chrome, gh, glab and the base tools); remove them with apt if unused.\n",
    ),
  )
}
