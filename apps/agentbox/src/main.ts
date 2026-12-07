#!/usr/bin/env bun
import { Command, Option } from "@commander-js/extra-typings"
import pc from "picocolors"
import pkg from "../package.json" with { type: "json" }
import { apiClient, callByName } from "./cli/api"
import { accessBlock } from "./cli/first-run"
import { loadConfig } from "./config"
import { log } from "./log"
import { startServer } from "./server/start"
import { resolveWebRoot } from "./web-root"

const program = new Command()
  .name("agentbox")
  .description("Your agent box: Hermes, Paseo and a shared browser on one VM, reachable over iroh")
  .version(pkg.version)
  // `agentbox update --version X` must not print agentbox's own version.
  .enablePositionalOptions()

async function serve(mode: "production" | "development") {
  const config = loadConfig(mode)
  const webRoot = mode === "development" ? null : resolveWebRoot()
  if (mode === "production" && !webRoot) log.warn("no embedded UI found, serving API only")
  const server = await startServer(config, webRoot)
  const shutdown = async (signal: string) => {
    log.info({ signal }, "shutting down")
    await server.stop()
    process.exit(0)
  }
  process.on("SIGINT", () => void shutdown("SIGINT"))
  process.on("SIGTERM", () => void shutdown("SIGTERM"))
}

const fail = (err: unknown) => {
  console.error(pc.red(`✖ ${(err as Error).message}`))
  process.exit(1)
}

program
  .command("up")
  .description("Install or repair everything on this host (idempotent; run as root)")
  .addOption(
    new Option("--listen <mode>", "lan: HTTPS on the LAN IP; local: loopback only (SSH tunnel)")
      .choices(["auto", "lan", "local"] as const)
      .default("auto" as const),
  )
  .option("--skip-install", "only render config and restart services")
  .option("--claim-token <file>", "hosted box: file with the claim token (deleted after use)")
  .option("--trusted-device <endpoint>", "hosted box: the cloud edge's iroh endpoint id")
  .option("--bake", "image build: install everything, no box identity, scrub for a snapshot")
  .action(async (opts) => {
    const { up } = await import("./host/up")
    await up({
      listen: opts.listen,
      skipInstall: Boolean(opts.skipInstall),
      claimToken: opts.claimToken,
      trustedDevice: opts.trustedDevice,
      bake: Boolean(opts.bake),
    }).catch(fail)
  })

program
  .command("update")
  .description(
    "Update to the latest release (or --version): signature checked, health-gated, rolled back on failure (root)",
  )
  .option("--version <version>", "this release instead of the latest (also older ones)")
  .option("--check", "only say whether a newer release is available")
  .addOption(
    new Option("--auto <state>", "daily updates with agentbox-update.timer").choices([
      "on",
      "off",
    ] as const),
  )
  .action(async (opts) => {
    const { update } = await import("./host/update")
    await update({ version: opts.version, check: Boolean(opts.check), auto: opts.auto }).catch(fail)
  })

program
  .command("uninstall")
  .description(
    "Remove services, users, Caddy config and binaries; data stays unless --purge (root)",
  )
  .option("--purge", "also delete the data: /var/lib/agentbox, /etc/agentbox and /home/agentbox")
  .option("-y, --yes", "do not ask for confirmation")
  .action(async (opts) => {
    const { uninstall } = await import("./host/uninstall")
    await uninstall({ purge: Boolean(opts.purge), yes: Boolean(opts.yes) }).catch(fail)
  })

program
  .command("serve")
  .description("Run the agentbox API and config UI in the foreground (systemd runs this)")
  .action(() => serve("production"))

program
  .command("dev")
  .description("Run the API for development (UI via `next dev` on :3100)")
  .action(() => serve("development"))

program
  .command("otp")
  .description("Issue a new one-time code to claim this box (run as root)")
  .action(async () => {
    const config = loadConfig("production")
    if (config.cloud)
      fail(
        new Error(
          "This box is claimed through Agentbox Cloud. `sudo agentbox reset-owner` sets a password for the SSH tunnel.",
        ),
      )
    try {
      const res = await apiClient(config).admin.issueOtp({ purpose: "claim" })
      console.log(`\n${accessBlock(config, { ...res, path: "/setup/" })}\n`)
    } catch (err) {
      fail(err)
    }
  })

program
  .command("reset-owner")
  .description("Issue a one-time code that lets the owner set a new password (run as root)")
  .action(async () => {
    const config = loadConfig("production")
    try {
      const res = await apiClient(config).admin.issueOtp({ purpose: "reset" })
      console.log(`\n${accessBlock(config, { ...res, path: "/reset/" })}\n`)
    } catch (err) {
      fail(err)
    }
  })

program
  .command("api")
  .description(
    'Call an agentbox API procedure, e.g. `agentbox api catalog.search --json \'{"q":"github"}\'`',
  )
  .argument("<procedure>", "dotted procedure name")
  .option("--json <input>", "input as JSON", "")
  .action(async (procedure, { json }) => {
    const config = loadConfig("production")
    try {
      const input = json ? JSON.parse(json) : undefined
      const out = await callByName(apiClient(config), procedure, input)
      console.log(JSON.stringify(out, null, 2))
    } catch (err) {
      fail(err)
    }
  })

program
  .command("doctor")
  .description("Check services, health endpoints and network exposure")
  .option("--json", "machine-readable output")
  .action(async ({ json }) => {
    const config = loadConfig("production")
    let checks: { id: string; level: string; message: string }[]
    try {
      checks = (await apiClient(config).system.doctor()).checks
    } catch (err) {
      checks = [
        {
          id: "service.config",
          level: "fail",
          message: `agentbox API not reachable: ${(err as Error).message}`,
        },
      ]
    }
    const failCount = checks.filter((c) => c.level === "fail").length
    if (json) console.log(JSON.stringify({ fail: failCount, checks }, null, 2))
    else
      for (const c of checks) {
        const icon =
          c.level === "ok" ? pc.green("✔") : c.level === "warn" ? pc.yellow("!") : pc.red("✖")
        console.log(`${icon} ${c.message}`)
      }
    process.exitCode = failCount ? 1 : 0
  })

program
  .command("backup")
  .description(
    "List the encrypted backups on this box; --now makes one (root; a timer runs it nightly)",
  )
  .option("--now", "back up now: database, secrets, config, agents' home, Hermes UI data, browser")
  .action(async ({ now }) => {
    const { backupList, backupNow } = await import("./backup/command")
    await (now ? backupNow() : backupList()).catch(fail)
  })

program
  .command("restore")
  .description("Restore a backup: stops agentbox, puts the data back, runs `agentbox up` (root)")
  .argument("<file>", "backup file (path or a name in /var/lib/agentbox/backups)")
  .option("--identity <file>", "age identity file, for a backup made on another box")
  .option("-y, --yes", "do not ask for confirmation")
  .action(async (file, opts) => {
    const { restore } = await import("./backup/command")
    await restore(file, { yes: Boolean(opts.yes), identity: opts.identity }).catch(fail)
  })

const host = program
  .command("host")
  .description("Root-only host actions (used through sudo by the agentbox service)")
host
  .command("apply")
  .argument("<action>", "restart | cli")
  .argument("<target>", "unit id or CLI id")
  .action(async (action, target) => {
    const { hostApplyAction } = await import("./host/apply")
    await hostApplyAction(action, target).catch(fail)
  })

program
  .command("connect")
  .description("Reach your box from this laptop over iroh: pairs once, then serves it on localhost")
  .argument("[endpoint]", "the box's iroh endpoint id (from Devices → Pair)")
  .option("--code <code>", "pairing code (first time only)")
  .option("--port <port>", "local port", "8080")
  .option("--name <name>", "device name shown on the box")
  .action(async (endpoint, opts) => {
    const { connect } = await import("./connect/connect")
    await connect({ endpoint, code: opts.code, port: Number(opts.port), name: opts.name }).catch(
      fail,
    )
  })

await program.parseAsync()
