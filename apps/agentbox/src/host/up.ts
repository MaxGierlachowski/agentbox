import { existsSync, readFileSync, realpathSync, statSync } from "node:fs"
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises"
import { hostname, tmpdir } from "node:os"
import { join } from "node:path"
import { type Artifact, CADDYFILE, COMPONENTS, HELPERS, SCRIPTS, UNITS } from "@workspace/providers"
import pc from "picocolors"
import pkg from "../../package.json" with { type: "json" }
import { CATALOG } from "../catalog/service"
import { accessBlock, writeFirstRun } from "../cli/first-run"
import { type CloudConfig, cloudMode, readCloudConfig } from "../cloud/config"
import { type Config, loadConfig } from "../config"
import { renderAccess } from "../devices/service"
import { exec, execOk } from "../exec"
import { HermesFiles, quoteEnv } from "../hermes/config"
import { boxWiring, namedProfiles, wireProfile } from "../hermes/profiles"
import { PRIVATE_TOOLS } from "../paseo/homes"
import { artifactDir, releaseArtifacts } from "../release"
import { setUpdateStage } from "../system/update"
import {
  type Arch,
  asUser,
  asUserOk,
  debArch,
  HOST_LOCK,
  lockUp,
  networkFacts,
  osRelease,
  persistentSecret,
  SVC_HOME,
  sha256,
  systemctl,
  writeIfChanged,
} from "./system"

const STATE_FILE = "/var/lib/agentbox/up-state.json"
const ETC = "/etc/agentbox"
const CLOUD_TOML = `${ETC}/cloud.toml`
const PASEO_HOME = `${SVC_HOME}/.paseo`
const HERMES_HOME = `${SVC_HOME}/.hermes`
/** Rules of Claude Code that belong to root, so no agent can lift them. */
const CLAUDE_POLICY = "/etc/claude-code/managed-settings.d/50-agentbox.json"
const CLAUDE_RULES = `${JSON.stringify({ permissions: { ask: [PRIVATE_TOOLS] } }, null, 2)}\n`
const PASEO_MCP_PORT = 6790
const BRIDGE_PORT = 8645
const HERMES_API_PORT = 8642

/** Fixed Ace settings: the box's browser, loopback only, and no updates or metrics on its own. */
const HERMES_SETTINGS: [string, string | number | boolean][] = [
  ["browser.cdp_url", "http://127.0.0.1:9333"],
  ["platforms.webhook.extra.host", "127.0.0.1"],
  ["updates.check", false],
  ["plugins.auto_update_check_hours", 0],
  ["plugins.auto_apply", false],
  ["telemetry.shared_metrics.enabled", false],
  ["telemetry.shared_metrics.send", false],
]

const PASEO_MCP_BRIDGE_TOKEN = `${ETC}/secrets/paseo-mcp-bridge`

/** Standard Webhooks secret shared by paseo-mcp and the bridge (whsec_ + base64). */
async function bridgeWebhookSecret() {
  const raw = await persistentSecret(`${ETC}/secrets/bridge-webhook`, 32)
  return `whsec_${Buffer.from(raw).toString("base64")}`
}

type Outcome = "noop" | "changed"

interface Ctx {
  arch: Arch
  work: string
  unlock: () => void
  state: Record<string, string>
  changed: string[]
  verbose: boolean
  /** Hosted box settings (ADR 0016); null on a self-hosted box. */
  cloud: CloudConfig | null
}

function loadState(): Record<string, string> {
  try {
    return JSON.parse(readFileSync(STATE_FILE, "utf8")) as Record<string, string>
  } catch {
    return {}
  }
}

let saving = Promise.resolve()
/** One write after the other: steps that run side by side save the same file. */
function saveState(state: Record<string, string>) {
  saving = saving.then(async () => {
    await writeIfChanged(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })
  })
  return saving
}

/** Steps under way: several during a parallel install. */
const running = new Set<string>()
const clearLine = process.stdout.isTTY ? "\x1b[K" : ""
/** The line of a running step. The panel reads the latest one from the log (cloud-init.ts). */
const showRunning = (label: string) =>
  process.stdout.write(`\r  ${pc.dim("…")} ${label}${clearLine}`)

async function step(ctx: Ctx, label: string, fn: () => Promise<Outcome>) {
  const started = Date.now()
  running.add(label)
  showRunning(label)
  const finish = (line: string) => {
    running.delete(label)
    process.stdout.write(`\r  ${line}${clearLine}\n`)
    const [next] = running
    if (next) showRunning(next)
  }
  try {
    const outcome = await fn()
    const secs = Math.round((Date.now() - started) / 1000)
    const note =
      outcome === "noop" ? pc.dim("noop") : pc.green(`done${secs >= 2 ? ` (${secs}s)` : ""}`)
    finish(`${pc.green("✔")} ${label.padEnd(44)} ${note}`)
    if (outcome === "changed") ctx.changed.push(label)
  } catch (err) {
    finish(`${pc.red("✖")} ${label}`)
    throw err
  }
}

/** Runs independent install lanes side by side; a failure surfaces once the others have ended. */
async function parallel(lanes: (() => Promise<void>)[]) {
  const results = await Promise.allSettled(lanes.map((lane) => lane()))
  const errors = results.flatMap((r) =>
    r.status === "rejected" ? [(r.reason as Error).message] : [],
  )
  if (errors.length) throw new Error(errors.join("\n"))
}

/** Runs an embedded install script once per input set (stamp), unless its check fails. */
async function script(
  ctx: Ctx,
  key: string,
  name: keyof typeof SCRIPTS,
  args: string[],
  check?: () => Promise<boolean>,
  env: Record<string, string> = {},
): Promise<Outcome> {
  const stamp = sha256(`${SCRIPTS[name]}\n${args.join("\0")}\n${JSON.stringify(env)}`)
  if (ctx.state[key] === stamp && (!check || (await check()))) return "noop"
  const file = join(ctx.work, `${name}.sh`)
  await writeFile(file, SCRIPTS[name], { mode: 0o700 })
  const lines: string[] = []
  // Shared: the lanes of one `up` run together, `host apply` (exclusive) waits for them.
  const r = await exec(["flock", "-s", "-w", "1800", HOST_LOCK, "bash", file, ...args], {
    env: { ...env, DEBIAN_FRONTEND: "noninteractive" },
    timeoutMs: 45 * 60_000,
    onLine: (l) => {
      lines.push(l)
      if (ctx.verbose) process.stdout.write(`\n    ${pc.dim(l)}`)
    },
  })
  if (r.code !== 0) {
    const tail = lines.slice(-15).join("\n    ")
    throw new Error(`${name} install failed (exit ${r.code}):\n    ${tail}`)
  }
  ctx.state[key] = stamp
  // A changed install (new version, new config) takes effect on the next start of its service.
  for (const unit of SCRIPT_UNITS[key] ?? []) ctx.state[`unit.${unit}`] = "restart"
  await saveState(ctx.state)
  return "changed"
}

/** Services to restart when an install script ran again (upgrade or changed configuration). */
const SCRIPT_UNITS: Record<string, string[]> = {
  node: ["agentbox-paseo.service", "agentbox-hermes-ui.service"],
  paseo: ["agentbox-paseo.service"],
  caddy: ["agentbox-caddy.service"],
  iroh: ["agentbox-iroh.service"],
  kasmvnc: ["agentbox-kasmvnc.service", "agentbox-chrome.service"],
  browser: ["agentbox-chrome.service"],
  hermes: ["agentbox-hermes.service"],
}

const binOk = async (argv: string[], match?: RegExp) => {
  const r = await exec(argv, { timeoutMs: 30_000 })
  return r.code === 0 && (!match || match.test(r.stdout + r.stderr))
}

// ---------------------------------------------------------------------------------------------

export interface UpOptions {
  listen: "auto" | "lan" | "local"
  skipInstall: boolean
  /** Hosted box: path of the control plane's claim token (never the token itself). */
  claimToken: string | null
  trustedDevice: string | null
}

async function newCtx(cloud: CloudConfig | null): Promise<Ctx> {
  const unlock = await lockUp()
  return {
    unlock,
    arch: debArch(),
    work: await mkdtemp(join(tmpdir(), "agentbox-up-")),
    state: loadState(),
    changed: [],
    verbose: process.env.AGENTBOX_VERBOSE === "1",
    cloud,
  }
}

function checkHost() {
  if (process.getuid?.() !== 0) throw new Error("Run as root (sudo)")
  const os = osRelease()
  if (os.id !== "ubuntu" || os.version !== "24.04")
    throw new Error(`agentbox supports Ubuntu 24.04 (this is ${os.pretty || "unknown"})`)
  if (!existsSync("/run/systemd/system")) throw new Error("systemd is required")
  return os
}

/**
 * Turns a fresh server into an image for new boxes: everything is installed, nothing is configured,
 * and whatever must differ from box to box is removed. Power off and take the snapshot afterwards.
 */
export async function prepareImage() {
  const os = checkHost()
  if (existsSync(`${ETC}/config.toml`) || existsSync(CLOUD_TOML))
    throw new Error("This server is already a box. Prepare an image on a fresh one.")
  const ctx = await newCtx(null)
  console.log(
    `\n${pc.bold("agentbox prepare-image")} ${pkg.version} · ${os.pretty} · ${ctx.arch}\n`,
  )
  try {
    // Otherwise the first update comes while the owner of a new box is already using it.
    await step(ctx, "Updates of Ubuntu", async () => {
      const apt = ["apt-get", "-o", "DPkg::Lock::Timeout=600", "-qq", "-y"]
      const opts = { env: { DEBIAN_FRONTEND: "noninteractive" }, timeoutMs: 30 * 60_000 }
      await execOk([...apt, "update"], opts)
      await execOk([...apt, "dist-upgrade"], opts)
      return "changed"
    })
    await install(ctx)
    const bridge = artifact("hermes-paseo-bridge")
    if (bridge)
      await step(ctx, "Ace's link to the coding agents", async () =>
        (await installBridge(ctx, bridge)) ? "changed" : "noop",
      )
    await step(ctx, "Remove what is unique to a box", async () => {
      // The KasmVNC script writes a key and a password: it runs again on every new box.
      delete ctx.state.kasmvnc
      await saveState(ctx.state)
      const keep = ["config.json"]
      const paseo = (await readdir(PASEO_HOME)).filter((f) => !keep.includes(f))
      const homes = ["/root", ...(await readdir("/home")).map((name) => join("/home", name))]
      const own = [
        // Whoever built the image must not have a way into the boxes made from it.
        ...homes.flatMap((home) =>
          [".ssh/authorized_keys", ".bash_history"].map((f) => join(home, f)),
        ),
        // Made again by the KasmVNC script.
        "/etc/ssl/private/ssl-cert-snakeoil.key",
        "/etc/ssl/certs/ssl-cert-snakeoil.pem",
        ...paseo.map((f) => join(PASEO_HOME, f)),
        ...["install_id", "log_hash_salt"].map((f) => join(HERMES_HOME, f)),
        ...[".vnc", ".kasmpasswd"].map((f) => join(SVC_HOME, f)),
      ]
      for (const path of own) await rm(path, { recursive: true, force: true })
      await execOk(["passwd", "-l", "root"])
      await execOk(["apt-get", "clean"])
      // The next boot is a first boot: new host keys, new machine id, its own user data.
      await execOk(["cloud-init", "clean", "--logs", "--machine-id"])
      return "changed"
    })
  } finally {
    await rm(ctx.work, { recursive: true, force: true })
    ctx.unlock()
  }
}

export async function up(opts: UpOptions) {
  const os = checkHost()
  const cloud = readCloudConfig(CLOUD_TOML)
  if (opts.claimToken && !cloudMode(cloud))
    throw new Error(`--claim-token needs ${CLOUD_TOML} with [cloud] enabled = true`)
  if (cloudMode(cloud) && opts.listen === "lan")
    throw new Error("A hosted box has no LAN listener (ADR 0016); use --listen local or auto")
  const ctx = await newCtx(cloud)
  console.log(`\n${pc.bold("agentbox up")} ${pkg.version} · ${os.pretty} · ${ctx.arch}\n`)
  try {
    await setUpdateStage("install")
    if (!opts.skipInstall) await install(ctx)
    await setUpdateStage("configure")
    const net = await configure(ctx, opts.listen)
    await setUpdateStage("restart")
    await start(ctx)
    if (cloudMode(cloud)) await finishCloud(ctx, opts)
    else await finish(ctx, net)
  } finally {
    await rm(ctx.work, { recursive: true, force: true })
    ctx.unlock()
  }
}

// ---- 1. install ------------------------------------------------------------------------------

async function install(ctx: Ctx) {
  const C = COMPONENTS
  await step(ctx, "Base packages, users, directories", () => script(ctx, "base", "base", []))
  await step(ctx, `agentbox ${pkg.version}`, installSelf)
  await step(ctx, `Node.js ${C.node.version}`, () =>
    script(ctx, "node", "node", [C.node.version], () =>
      binOk(["/usr/local/bin/node", "--version"], new RegExp(C.node.version)),
    ),
  )
  // Ace takes the longest, so everything else runs next to it. Only the second lane uses apt.
  await parallel([
    async () => {
      await step(ctx, `Ace ${C.hermes.version} (takes a few minutes)`, () =>
        script(
          ctx,
          "hermes",
          "hermes",
          [C.hermes.version, "agentbox", HERMES_HOME],
          () => binOk(["/usr/local/bin/hermes", "--version"]),
          { HERMES_COMMIT: C.hermes.commit },
        ),
      )
    },
    async () => {
      for (const cli of ["gh", "glab"] as const) {
        const c = C[cli]
        await step(ctx, `${cli} ${c.version}`, () =>
          script(ctx, cli, "deb", [cli, c.version, c.url(ctx.arch), c.sha256[ctx.arch]]),
        )
      }
      await step(ctx, `KasmVNC ${C.kasmvnc.version} (browser stream)`, () =>
        script(ctx, "kasmvnc", "kasmvnc", []),
      )
      await step(ctx, "Google Chrome", () =>
        script(ctx, "browser", "browser", [], () =>
          binOk(["/usr/local/bin/agentbox-chrome", "--version"]),
        ),
      )
    },
    async () => {
      await step(ctx, `Coding agents ${C.paseo.version}`, () =>
        script(ctx, "paseo", "paseo", [C.paseo.version, "agentbox", PASEO_HOME], () =>
          binOk(["/usr/local/bin/paseo", "--version"]),
        ),
      )
      await step(ctx, `Claude Code ${C.claude.version}`, () =>
        script(ctx, "claude", "claude", [C.claude.version], () =>
          binOk(["/usr/local/bin/claude", "--version"], new RegExp(C.claude.version)),
        ),
      )
      await step(ctx, `Caddy ${C.caddy.version}`, () =>
        script(ctx, "caddy", "caddy", [], () => binOk(["/usr/local/bin/caddy", "version"])),
      )
      await step(ctx, `iroh gateway ${C.iroh.version}`, () =>
        script(ctx, "iroh", "iroh", [], () => binOk(["/usr/local/bin/iroh-gateway", "--version"])),
      )
      // hermes-ui is agentbox-ui's component id on the box (legacy name); the log shows the product.
      for (const a of releaseArtifacts())
        await step(ctx, `${a.name === "hermes-ui" ? "agentbox-ui" : a.name} ${a.version}`, () =>
          script(ctx, `artifact.${a.name}`, "tarball", [a.name, a.version, a.url, a.sha256], () =>
            Promise.resolve(existsSync(artifactDir(a))),
          ),
        )
    },
  ])
  await step(ctx, "Helpers", async () => {
    let changed = false
    for (const [file, content] of Object.entries(HELPERS))
      changed =
        (await writeIfChanged(`/usr/local/lib/agentbox/${file}`, content, { mode: 0o755 })) ||
        changed
    const current = join("/opt/agentbox/vendor/hermes-agent", "current")
    if (
      !existsSync(current) ||
      (await readlink(current).catch(() => "")) !== COMPONENTS.hermes.version
    ) {
      await rm(current, { force: true })
      await symlink(COMPONENTS.hermes.version, current)
      changed = true
    }
    const accounts = artifact("paseo-multi-account")
    if (accounts) {
      const wrapper = `#!/bin/sh\n# paseo-multi-account CLI (agentbox wrapper)\nexport PASEO_HOME="\${PASEO_HOME:-${PASEO_HOME}}"\nexec /usr/local/bin/node ${artifactDir(accounts)}/bin/paseo-claude-accounts.mjs "$@"\n`
      changed =
        (await writeIfChanged("/usr/local/bin/paseo-claude-accounts", wrapper, { mode: 0o755 })) ||
        changed
    }
    return changed ? "changed" : "noop"
  })
}

const artifact = (name: Artifact["name"]) => releaseArtifacts().find((a) => a.name === name) ?? null

/** Copies the running binary to /opt/agentbox/releases/<v> and points /usr/local/bin/agentbox at it. */
async function installSelf(): Promise<Outcome> {
  const exe = realpathSync(process.execPath)
  const dir = `/opt/agentbox/releases/${pkg.version}`
  const target = `${dir}/agentbox`
  let changed = false
  if (
    exe !== target &&
    !(
      existsSync(target) &&
      sha256(readFileSync(target, "latin1")) === sha256(readFileSync(exe, "latin1"))
    )
  ) {
    await mkdir(dir, { recursive: true, mode: 0o755 })
    await copyFile(exe, `${target}.new`)
    await execOk(["chmod", "0755", `${target}.new`])
    await execOk(["mv", "-f", `${target}.new`, target])
    changed = true
  }
  for (const [link, to] of [
    ["/opt/agentbox/current", dir],
    ["/usr/local/bin/agentbox", "/opt/agentbox/current/agentbox"],
  ] as const) {
    if ((await readlink(link).catch(() => "")) !== to) {
      await rm(link, { force: true })
      await symlink(to, link)
      changed = true
    }
  }
  return changed ? "changed" : "noop"
}

// ---- 2. configure ----------------------------------------------------------------------------

interface Net {
  mode: "lan" | "local"
  ip: string | null
  lanUrl: string | null
  fingerprint: string | null
}

async function configure(ctx: Ctx, listen: "auto" | "lan" | "local"): Promise<Net> {
  const net = await networkFacts()
  // A hosted box is reached only through the edge over iroh: never a LAN listener.
  const mode: Net["mode"] = cloudMode(ctx.cloud)
    ? "local"
    : listen === "auto"
      ? net.hasPublic || !net.primary
        ? "local"
        : "lan"
      : listen
  const result: Net = {
    mode,
    ip: mode === "lan" ? net.primary : null,
    lanUrl: null,
    fingerprint: null,
  }
  if (mode === "lan" && !result.ip)
    throw new Error("No LAN address found; use --listen local and an SSH tunnel")

  await step(
    ctx,
    `Edge config (${mode === "lan" ? `LAN https://${result.ip}:8443` : "loopback only"})`,
    async () => {
      let changed = false
      // Boxes from before the edge-secret file get a new secret, once.
      const proxySecret = await persistentSecret(`${ETC}/secrets/edge-secret`)
      await rm(`${ETC}/secrets/proxy-secret`, { force: true })
      changed =
        (await writeIfChanged(`${ETC}/proxy-secret`, `${proxySecret}\n`, {
          mode: 0o640,
          owner: "root",
          group: "agentbox",
        })) || changed
      changed =
        (await writeIfChanged(`${ETC}/env/caddy.env`, `AGENTBOX_PROXY_SECRET=${proxySecret}\n`, {
          mode: 0o600,
        })) || changed
      if (mode === "lan" && result.ip) {
        const tls = await ensureCert(result.ip)
        result.fingerprint = tls.fingerprint
        result.lanUrl = `https://${result.ip}:8443`
        changed = tls.changed || changed
      }
      const caddyfile =
        mode === "lan"
          ? CADDYFILE.replace(/^# @LAN_(BEGIN|END)@\n/gm, "")
          : CADDYFILE.replace(/^# @LAN_BEGIN@\n[\s\S]*?^# @LAN_END@\n/m, "")
      changed = (await writeIfChanged(`${ETC}/Caddyfile`, caddyfile, { mode: 0o644 })) || changed
      // cloud-init writes cloud.toml root-only; the service reads the callback settings from it.
      if (existsSync(CLOUD_TOML)) {
        await execOk(["chown", "root:agentbox", CLOUD_TOML])
        await execOk(["chmod", "0640", CLOUD_TOML])
      }
      // `caddy validate` provisions the local CA dir: run it as the edge user.
      const v = await exec(
        [
          "runuser",
          "-u",
          "agentbox-edge",
          "--",
          "env",
          "HOME=/var/lib/agentbox/caddy",
          `AGENTBOX_PROXY_SECRET=x`,
          "/usr/local/bin/caddy",
          "validate",
          "--config",
          `${ETC}/Caddyfile`,
          "--adapter",
          "caddyfile",
        ],
        { cwd: "/" },
      )
      if (v.code !== 0)
        throw new Error(
          `Caddyfile invalid: ${(v.stderr || v.stdout).trim().split("\n").slice(-3).join(" ")}`,
        )
      const toml = [
        "# agentbox host config (written by `agentbox up`). Re-run `sudo agentbox up` after editing.",
        `listen = "${mode}"`,
        ...(result.lanUrl ? [`lan_url = "${result.lanUrl}"`] : []),
        ...(result.fingerprint ? [`cert_fingerprint = "${result.fingerprint}"`] : []),
        ...existingTomlExtras(),
        "",
      ].join("\n")
      changed =
        (await writeIfChanged(`${ETC}/config.toml`, toml, {
          mode: 0o640,
          owner: "root",
          group: "agentbox",
        })) || changed
      return changed ? "changed" : "noop"
    },
  )

  await step(ctx, "Services (systemd units, sudo helper)", async () => {
    let changed = false
    const hermesUi = artifact("hermes-ui")
    for (const [name, text] of Object.entries(UNITS)) {
      if (name === "agentbox-hermes-ui.service" && !hermesUi) continue
      const body = text.replaceAll("@AGENTBOX_UI_DIR@", hermesUi ? artifactDir(hermesUi) : "")
      if (await writeIfChanged(`/etc/systemd/system/${name}`, body)) {
        changed = true
        ctx.state[`unit.${name}`] = "restart"
      }
    }
    const sudoers =
      "# agentbox: the service may run only the fixed `agentbox host apply` actions as root.\nagentbox ALL=(root) NOPASSWD: /usr/local/bin/agentbox host apply *\n"
    const sudoersFile = "/etc/sudoers.d/agentbox"
    if (!existsSync(sudoersFile) || readFileSync(sudoersFile, "utf8") !== sudoers) {
      await writeIfChanged(`${sudoersFile}.new`, sudoers, { mode: 0o440 })
      await execOk(["visudo", "-cf", `${sudoersFile}.new`])
      await execOk(["mv", "-f", `${sudoersFile}.new`, sudoersFile])
      changed = true
    }
    if (changed) await systemctl("daemon-reload")
    const units = Object.keys(UNITS).filter(
      (u) =>
        u !== "agentbox-iroh-reload.service" && (hermesUi || u !== "agentbox-hermes-ui.service"),
    )
    await systemctl("enable", "--quiet", ...units)
    await saveState(ctx.state)
    return changed ? "changed" : "noop"
  })
  return result
}

function existingTomlExtras() {
  // Keep user-set keys (pwa_url, [iroh], [e2e], [features]) across re-renders.
  const file = `${ETC}/config.toml`
  if (!existsSync(file)) return []
  const text = readFileSync(file, "utf8")
  const keep: string[] = []
  let section = ""
  for (const line of text.split("\n")) {
    const s = line.match(/^\s*\[([^\]]+)\]/)?.[1]
    if (s) section = s
    // A pwa_url on the old Pages path (Hermes UI, before its repo became agentbox-ui) is dropped:
    // GitHub does not redirect Pages, so pairing links would break; the default is the new path.
    if (!section && /^\s*pwa_url\s*=.*maxgierlachowski\.github\.io\/hermes-ui\b/i.test(line))
      continue
    if (section || /^\s*pwa_url\s*=/.test(line)) keep.push(line)
  }
  return keep.filter((l, i, all) => l.trim() || all[i - 1]?.trim())
}

/** Self-signed ECDSA certificate for the LAN listener; stable fingerprint, renewed if the IP changes. */
async function ensureCert(ip: string) {
  const dir = `${ETC}/tls`
  const cert = `${dir}/cert.pem`
  const key = `${dir}/key.pem`
  let changed = false
  const hasIp =
    existsSync(cert) &&
    (
      await exec(["openssl", "x509", "-in", cert, "-noout", "-ext", "subjectAltName"])
    ).stdout.includes(`IP Address:${ip}`)
  if (!hasIp) {
    await mkdir(dir, { recursive: true, mode: 0o755 })
    const host = hostname()
    await execOk([
      "openssl",
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-days",
      "825",
      "-subj",
      `/CN=agentbox ${host}`,
      "-keyout",
      key,
      "-out",
      cert,
      "-addext",
      `subjectAltName=IP:${ip},IP:127.0.0.1,DNS:localhost,DNS:${host},DNS:${host}.local`,
      "-addext",
      "extendedKeyUsage=serverAuth",
    ])
    changed = true
  }
  await execOk(["chown", "root:agentbox-edge", key, cert])
  await execOk(["chmod", "0640", key])
  await execOk(["chmod", "0644", cert])
  const fp =
    (await execOk(["openssl", "x509", "-in", cert, "-noout", "-fingerprint", "-sha256"])).stdout
      .split("=")[1]
      ?.trim() ?? null
  return { changed, fingerprint: fp }
}

// ---- 3. start and wire -----------------------------------------------------------------------

async function restartIfChanged(ctx: Ctx, unit: string) {
  const flagged = ctx.state[`unit.${unit}`] === "restart"
  const active = (await systemctl("is-active", "--quiet", unit)).code === 0
  if (!active || flagged) {
    await systemctl(active ? "restart" : "start", unit)
    delete ctx.state[`unit.${unit}`]
    await saveState(ctx.state)
    return true
  }
  return false
}

const EDGE_FILES = ["Caddyfile", "env/caddy.env", "tls/cert.pem"]

/** Caddy and agentbox read their config, secrets and certificate only at their start. */
async function configIsNewer(unit: string, names: string[]) {
  const show = ["show", "-p", "ActiveEnterTimestamp", "--timestamp=unix", "--value"]
  const started = (await systemctl(...show, unit)).stdout.trim().slice(1)
  const files = names.map((name) => `${ETC}/${name}`)
  const written = files.filter(existsSync).map((file) => statSync(file).mtimeMs / 1000)
  return Math.max(...written) > Number(started) + 1
}

/** The service keeps running the old binary after an update, also when install.sh replaced it. */
async function runsOldBinary(unit: string) {
  const pid = (await systemctl("show", "-p", "MainPID", "--value", unit)).stdout.trim()
  const running = await readlink(`/proc/${pid}/exe`).catch(() => null)
  return running !== null && running !== realpathSync("/usr/local/bin/agentbox")
}

async function waitFor(what: string, fn: () => Promise<boolean>, ms = 90_000) {
  const until = Date.now() + ms
  while (Date.now() < until) {
    if (await fn().catch(() => false)) return
    await Bun.sleep(1000)
  }
  throw new Error(
    `${what} did not come up within ${Math.round(ms / 1000)}s (journalctl -u <unit> for details)`,
  )
}

const httpOk =
  (url: string, any = false) =>
  async () => {
    const res = await fetch(url, { signal: AbortSignal.timeout(3000) }).catch(() => null)
    return Boolean(res && (any || res.ok))
  }

async function start(ctx: Ctx) {
  const paseoMcp = artifact("paseo-mcp")
  const accounts = artifact("paseo-multi-account")
  const bridge = artifact("hermes-paseo-bridge")
  const hermesUi = artifact("hermes-ui")

  await step(ctx, "Firewall and edge", async () => {
    let changed = false
    if (await configIsNewer("agentbox-caddy.service", EDGE_FILES))
      ctx.state["unit.agentbox-caddy.service"] = "restart"
    for (const u of ["agentbox-firewall.service", "agentbox-caddy.service"])
      changed = (await restartIfChanged(ctx, u)) || changed
    await waitFor("Caddy", httpOk("http://127.0.0.1:8080/healthz"))
    return changed ? "changed" : "noop"
  })

  // Made before the lanes that read them side by side.
  await persistentSecret(PASEO_MCP_BRIDGE_TOKEN)
  await bridgeWebhookSecret()
  await agentboxUiNotifyToken()

  await parallel([
    () =>
      step(ctx, "Coding agents (service and plugins)", async () => {
        const plugins = [
          ["paseo-mcp", paseoMcp],
          ["claude-accounts-usage", accounts],
        ].filter((p): p is [string, Artifact] => Boolean(p[1]))
        // Settings and plugins first: the daemon then loads the plugins by itself when it starts.
        let changed = await writeIfChanged(CLAUDE_POLICY, CLAUDE_RULES)
        if (paseoMcp) changed = (await configurePaseoMcp(ctx, paseoMcp)) || changed
        changed = (await presetPaseo(ctx, plugins)) || changed
        changed = (await restartIfChanged(ctx, "agentbox-paseo.service")) || changed
        await waitFor("Coding agents", httpOk("http://127.0.0.1:6767/api/health"))
        for (const [id, a] of plugins) {
          const key = `plugin.${id}`
          if (ctx.state[key] === a.sha256) continue
          await waitFor("Coding agents service", async () =>
            /running/.test((await paseo("daemon", "status")).stdout),
          )
          await paseo("plugin", "remove", id)
          await asUserOk([PASEO, "plugin", "install", artifactDir(a), "--home", PASEO_HOME])
          ctx.state[key] = a.sha256
          await saveState(ctx.state)
          changed = true
        }
        // Ace needs its tools right away; the accounts may still be loading.
        if (paseoMcp)
          await waitFor(
            "Coding agent tools",
            httpOk(`http://127.0.0.1:${PASEO_MCP_PORT}/mcp`, true),
          )
        return changed ? "changed" : "noop"
      }),
    () =>
      step(ctx, "Ace (settings, connectors, skills)", async () =>
        paseoMcp && (await configureHermes(ctx, bridge)) ? "changed" : "noop",
      ),
    () =>
      step(ctx, "Browser (KasmVNC + Chrome)", async () => {
        let changed = false
        for (const u of ["agentbox-kasmvnc.service", "agentbox-chrome.service"])
          changed = (await restartIfChanged(ctx, u)) || changed
        await waitFor("Chrome CDP", httpOk("http://127.0.0.1:9333/json/version"), 120_000)
        return changed ? "changed" : "noop"
      }),
  ])

  // After the coding agents, so that Ace finds their tools when it starts.
  await step(ctx, "Ace", async () => {
    await execOk(["chown", "-R", "agentbox:agentbox", `${SVC_HOME}/.claude`, `${SVC_HOME}/.config`])
    const changed = await restartIfChanged(ctx, "agentbox-hermes.service")
    // Any answer means the API server listens (the setup guide chats through it).
    if (paseoMcp)
      await waitFor("Ace", httpOk(`http://127.0.0.1:${HERMES_API_PORT}/health`, true), 120_000)
    return changed ? "changed" : "noop"
  })

  await step(ctx, "agentbox, agentbox-ui and iroh gateway", async () => {
    let changed = false
    // The config server owns this file afterwards; the gateway refuses to start without it.
    const access = "/var/lib/agentbox/iroh-access/access.env"
    if (!existsSync(access))
      await writeIfChanged(access, renderAccess([], false), { mode: 0o640, owner: "agentbox" })
    const units = [
      "agentbox-config.service",
      "agentbox-iroh.service",
      "agentbox-iroh-reload.path",
      "agentbox.target",
    ]
    if (hermesUi) units.splice(1, 0, "agentbox-hermes-ui.service")
    const isStale =
      (await runsOldBinary("agentbox-config.service")) ||
      (await configIsNewer("agentbox-config.service", ["config.toml"]))
    if (isStale) ctx.state["unit.agentbox-config.service"] = "restart"
    for (const u of units) changed = (await restartIfChanged(ctx, u)) || changed
    await waitFor("agentbox API", httpOk("http://127.0.0.1:7777/healthz"))
    if (hermesUi) await waitFor("agentbox-ui", httpOk("http://127.0.0.1:8787/api/health"))
    // /healthz answers 503 while no relay is reachable; any answer means the gateway runs.
    await waitFor("iroh gateway", httpOk("http://127.0.0.1:8090/healthz", true))
    return changed ? "changed" : "noop"
  })
}

/**
 * Token scripts on the box use for agentbox-ui's `POST /api/notify` (loopback only; there is no board
 * token in proxy mode). An imported Hermes home may already carry one in its .env (scripts that used
 * it on a laptop): that value is kept, so those scripts keep working on the box. agentbox-ui was
 * called Hermes UI up to 0.8.0, so the older HERMES_UI_NOTIFY_TOKEN counts as well.
 */
async function agentboxUiNotifyToken() {
  const file = `${ETC}/secrets/hermes-ui-notify`
  const envPath = `${HERMES_HOME}/.env`
  const text = existsSync(envPath) ? readFileSync(envPath, "utf8") : ""
  const fromEnv = ["AGENTBOX_UI_NOTIFY_TOKEN", "HERMES_UI_NOTIFY_TOKEN"]
    .map(
      (name) =>
        text.match(
          new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=\\s*["']?([^"'\\s]+)["']?\\s*$`, "m"),
        )?.[1],
    )
    .find((v) => v && v.length >= 16)
  if (fromEnv) {
    await writeIfChanged(file, `${fromEnv}\n`, { mode: 0o600 })
    return fromEnv
  }
  return persistentSecret(file)
}

const PASEO = "/usr/local/bin/paseo"
const paseo = (...args: string[]) => asUser([PASEO, ...args, "--home", PASEO_HOME])

/** Before the first start: allows plugins and names ours. Later ones go through the running daemon. */
async function presetPaseo(ctx: Ctx, plugins: [string, Artifact][]) {
  const config = JSON.parse(readFileSync(`${PASEO_HOME}/config.json`, "utf8")) as {
    pluginsEnabled?: boolean
    plugins?: object
    daemon?: { relay?: { enabled?: boolean } }
  }
  const set = (key: string, value: string) =>
    asUserOk([PASEO, "daemon", "config", "set", key, value, "--home", PASEO_HOME, "-q"])
  // The owner's switch (ADR 0029). Without a value Paseo would turn the relay on.
  if (config.daemon?.relay?.enabled === undefined) await set("daemon.relay.enabled", "false")
  if (!config.pluginsEnabled) await set("pluginsEnabled", "true")
  if (!config.plugins) {
    const entries = plugins.map(([id, a]) => [
      id,
      { source: "directory", path: artifactDir(a), enabled: true },
    ])
    await set("plugins", JSON.stringify(Object.fromEntries(entries)))
    for (const [id, a] of plugins) ctx.state[`plugin.${id}`] = a.sha256
  }
  if (config.pluginsEnabled && config.plugins) return false
  // A running daemon reads this only when it starts.
  ctx.state["unit.agentbox-paseo.service"] = "restart"
  await saveState(ctx.state)
  return true
}

/** paseo-mcp: HTTP endpoint on loopback, a token for agentbox-ui, the bridge webhook, stdio config. */
async function configurePaseoMcp(ctx: Ctx, a: Artifact) {
  let changed = false
  const token = await persistentSecret(`${ETC}/secrets/paseo-mcp-hermes-ui`)
  const hash = (
    await asUserOk(["/usr/local/bin/node", `${artifactDir(a)}/dist/admin.js`, "hash"], {
      stdin: token,
    })
  ).stdout.trim()
  const bridgeToken = await persistentSecret(PASEO_MCP_BRIDGE_TOKEN)
  const bridgeHash = (
    await asUserOk(["/usr/local/bin/node", `${artifactDir(a)}/dist/admin.js`, "hash"], {
      stdin: bridgeToken,
    })
  ).stdout.trim()
  const managed = {
    http: { enabled: true, port: PASEO_MCP_PORT, bind: "127.0.0.1" },
    tokens: [
      { id: "hermes-ui", label: "hermes-ui", scope: "full", origin: "hermes-ui", hash },
      // The bridge long-polls agent events of agents Hermes started.
      {
        id: "bridge",
        label: "hermes-paseo-bridge",
        scope: "read",
        labelFilter: { origin: "hermes" },
        hash: bridgeHash,
      },
    ],
    // Second intake: signed webhook to the bridge's loopback receiver (deduplicated with the long-poll).
    webhooks: [
      {
        id: "bridge-webhook",
        label: "hermes-paseo-bridge",
        url: `http://127.0.0.1:${BRIDGE_PORT}/paseo/events`,
        signature: "standard-webhooks",
        secret: await bridgeWebhookSecret(),
        types: ["agent.turn_ended", "agent.permission_requested", "agent.closed"],
        labels: { origin: "hermes" },
      },
    ],
    allowedRoots: [`${SVC_HOME}/work`],
    originLabel: "hermes",
    defaultMode: "auto",
  }
  changed =
    (await writeIfChanged(
      `${PASEO_HOME}/paseo-mcp.managed.json`,
      `${JSON.stringify(managed, null, 2)}\n`,
      { mode: 0o600, owner: "agentbox" },
    )) || changed
  const stdio = {
    daemonUrl: "ws://127.0.0.1:6767/ws",
    allowedRoots: [`${SVC_HOME}/work`],
    originLabel: "hermes",
    defaultProvider: "claude",
    // Agents work on their own in the project. Their private claude.ai connections ask, and Ace
    // must not answer for the owner.
    defaultMode: "auto",
    ownerOnly: [PRIVATE_TOOLS],
    events: { enabled: true },
  }
  changed =
    (await writeIfChanged(
      `${SVC_HOME}/.config/paseo-mcp/config.json`,
      `${JSON.stringify(stdio, null, 2)}\n`,
      { mode: 0o600, owner: "agentbox" },
    )) || changed
  const proxySecret = readFileSync(`${ETC}/proxy-secret`, "utf8").trim()
  const notifyToken = await agentboxUiNotifyToken()
  // agentbox-ui ≥ 0.9.0 reads AGENTBOX_UI_* (and still HERMES_UI_* as a fallback).
  const uiEnv = `AGENTBOX_UI_PROXY_SECRET=${proxySecret}\nAGENTBOX_UI_NOTIFY_TOKEN=${notifyToken}\nPASEO_MCP_TOKEN=${token}\n${loadConfig("production").boxes ? "AGENTBOX_UI_BOXES=1\n" : ""}`
  if (await writeIfChanged(`${ETC}/env/hermes-ui.env`, uiEnv, { mode: 0o600 })) {
    // systemd reads the env file only on start.
    ctx.state["unit.agentbox-hermes-ui.service"] = "restart"
    await saveState(ctx.state)
    changed = true
  }
  return changed
}

/** Hermes' CLI as the service user, who must own what was written as root (atomic renames). */
async function hermes(args: string[]) {
  const written = ["config.yaml", ".env", "plugins", "profiles"]
    .map((name) => join(HERMES_HOME, name))
    .filter(existsSync)
  if (written.length) await execOk(["chown", "-R", "agentbox:agentbox", ...written])
  return asUser(["/usr/local/bin/hermes", ...args], { env: { HERMES_HOME } })
}

/** Installs the bridge as a Hermes plugin; its Python deps make this the slow part of a first start. */
async function installBridge(ctx: Ctx, bridge: Artifact) {
  let changed = false
  const dest = `${HERMES_HOME}/plugins/hermes-paseo-bridge`
  if (ctx.state["bridge"] !== bridge.sha256) {
    await rm(dest, { recursive: true, force: true })
    await mkdir(`${HERMES_HOME}/plugins`, { recursive: true })
    await execOk(["cp", "-r", artifactDir(bridge), dest])
    ctx.state["bridge"] = bridge.sha256
    changed = true
  }
  // Checked on every run: enabling installs the plugin's Python deps and can fail.
  const enabled = async () =>
    /^enabled\s+\S+\s+\S+\s+hermes-paseo-bridge\s*$/m.test(
      (await hermes(["plugins", "list", "--plain", "--no-bundled"])).stdout,
    )
  if (!(await enabled())) {
    const r = await hermes(["plugins", "enable", "hermes-paseo-bridge"])
    if (!(await enabled()))
      throw new Error(
        `could not enable hermes-paseo-bridge: ${(r.stderr || r.stdout).trim().split("\n").slice(-4).join(" ")}`,
      )
    changed = true
  }
  return changed
}

const OWN_FILES = `for f do chown -h agentbox:agentbox "$f" || [ ! -e "$f" ] || exit 1; done`

/** Gives the service user what root wrote. Database files of the running Ace may vanish meanwhile. */
const ownHermesHome = () =>
  execOk([
    ...["find", HERMES_HOME, "-ignore_readdir_race"],
    ...["(", "!", "-user", "agentbox", "-o", "!", "-group", "agentbox", ")"],
    ...["-exec", "sh", "-c", OWN_FILES, "sh", "{}", "+"],
  ])

/** Hermes: the paseo MCP server and the bridge in every profile, browser CDP and the agentbox skills. */
async function configureHermes(ctx: Ctx, bridge: Artifact | null) {
  let changed = false
  const files = new HermesFiles(HERMES_HOME)
  const wiring = boxWiring()
  if (wiring && JSON.stringify(files.mcpServers().paseo) !== JSON.stringify(wiring.paseoServer)) {
    await files.setMcpServer("paseo", wiring.paseoServer)
    changed = true
  }
  // Written directly: every CLI call starts Python and costs seconds on a new box.
  if (await files.setValues(HERMES_SETTINGS)) changed = true
  // Once for everything: a `sudo hermes` may have left files that the service user cannot write.
  await ownHermesHome()
  if (bridge) {
    changed = (await installBridge(ctx, bridge)) || changed
    const settings = {
      allow_gateway_injection: true,
      settings: {
        listen_port: BRIDGE_PORT,
        paseo_mcp_url: `http://127.0.0.1:${PASEO_MCP_PORT}/mcp`,
        fallback: { mode: "home" },
      },
    }
    const entry = (files.readConfig().plugins as { entries?: Record<string, unknown> } | undefined)
      ?.entries?.["hermes-paseo-bridge"]
    if (JSON.stringify(entry) !== JSON.stringify(settings)) {
      await files.updateConfig((doc) =>
        doc.setIn(["plugins", "entries", "hermes-paseo-bridge"], doc.createNode(settings)),
      )
      changed = true
    }
    const env: Record<string, string> = {
      HERMES_PASEO_BRIDGE_SECRET: await bridgeWebhookSecret(),
      HERMES_PASEO_BRIDGE_PASEO_MCP_TOKEN: await persistentSecret(PASEO_MCP_BRIDGE_TOKEN),
    }
    const current = existsSync(files.envPath) ? readFileSync(files.envPath, "utf8") : ""
    // agentbox-ui notify for scripts Hermes runs (cron jobs): only added when missing, an existing
    // value (imported home) is the token itself (agentboxUiNotifyToken). HERMES_UI_NOTIFY_* lines
    // from before the rename (Hermes UI ≤ 0.8.0) stay as they are, for scripts that still use them.
    if (!/^\s*(?:export\s+)?AGENTBOX_UI_NOTIFY_TOKEN\s*=/m.test(current)) {
      Object.assign(env, { AGENTBOX_UI_NOTIFY_TOKEN: await agentboxUiNotifyToken() })
    }
    if (!/^\s*(?:export\s+)?AGENTBOX_UI_NOTIFY_URL\s*=/m.test(current)) {
      Object.assign(env, { AGENTBOX_UI_NOTIFY_URL: "http://127.0.0.1:8787/api/notify" })
    }
    if (Object.entries(env).some(([k, v]) => !current.includes(`${k}=${quoteEnv(v)}`))) {
      await files.setEnv(env)
      changed = true
    }
  }
  // Hermes' OpenAI compatible API server, loopback only: the setup guide in the config UI chats
  // through it. The key also lives in this .env, which the config service reads (same user).
  const api = {
    API_SERVER_KEY: await persistentSecret(`${ETC}/secrets/hermes-api`),
    API_SERVER_HOST: "127.0.0.1",
    API_SERVER_PORT: String(HERMES_API_PORT),
  }
  const envNow = existsSync(files.envPath) ? readFileSync(files.envPath, "utf8") : ""
  if (Object.entries(api).some(([k, v]) => !envNow.includes(`${k}=${quoteEnv(v)}`))) {
    await files.setEnv(api)
    changed = true
  }
  // Named profiles get the same paseo MCP server and their own bridge (zero-config, discovery).
  if (wiring)
    for (const profile of namedProfiles(HERMES_HOME))
      changed = (await wireProfile(HERMES_HOME, profile, wiring, hermes)) || changed
  // agentbox-* skills: the box operates itself through these.
  for (const [path, entries] of Object.entries(CATALOG.skills)) {
    const name = path.split("/").pop() as string
    for (const root of [
      `${HERMES_HOME}/skills/agentbox/${name}`,
      `${SVC_HOME}/.claude/skills/${name}`,
    ])
      for (const [rel, content] of Object.entries(entries))
        changed =
          (await writeIfChanged(join(root, rel), content, { mode: 0o644, owner: "agentbox" })) ||
          changed
  }
  await ownHermesHome()
  // Hermes reads config.yaml and .env at start: a change needs a restart on an existing box too.
  if (changed) ctx.state["unit.agentbox-hermes.service"] = "restart"
  return changed
}

// ---- 4. finish --------------------------------------------------------------------------------

async function summary(ctx: Ctx) {
  const services = (await exec(["systemctl", "is-active", ...SERVICE_UNITS])).stdout
    .trim()
    .split("\n")
  const healthy = services.filter((s) => s === "active").length
  console.log("")
  const allGood = healthy === SERVICE_UNITS.length
  console.log(
    `${allGood ? pc.green("✔") : pc.yellow("!")} Agentbox is running (${healthy}/${SERVICE_UNITS.length} services healthy)${ctx.changed.length ? "" : pc.dim(" · noop")}`,
  )
  if (!allGood)
    console.log(pc.yellow("  Check `agentbox doctor` and `journalctl -u 'agentbox-*'`."))
}

async function finish(ctx: Ctx, net: Net) {
  const config = loadConfig("production")
  await summary(ctx)
  const token = existsSync("/run/agentbox/cli.token")
    ? readFileSync("/run/agentbox/cli.token", "utf8").trim()
    : null
  if (!token) return
  await saveRelay(config)
  const claimed = await fetch("http://127.0.0.1:7777/api/setup/status")
    .then((r) => r.json() as Promise<{ claimed: boolean }>)
    .then((b) => b.claimed)
    .catch(() => false)
  if (claimed) {
    const where =
      net.lanUrl ?? "http://localhost:8080 (through `ssh -L 8080:127.0.0.1:8080 <you>@<vm>`)"
    console.log(`  Open:  ${pc.bold(where)}  ${pc.dim("(already claimed)")}\n`)
    return
  }
  const { apiClient } = await import("../cli/api")
  const otp = await apiClient(config).admin.issueOtp({ purpose: "claim" })
  const block = accessBlock(config, { ...otp, path: "/setup/" }, process.env.SUDO_USER || "<you>")
  console.log(`${block}\n`)
  await writeFirstRun("/var/lib/agentbox/first-run.txt", block)
}

/** An own relay given to the installer; later it is changed in the settings. */
async function saveRelay(config: Config) {
  const { AGENTBOX_RELAY_URL: url, AGENTBOX_RELAY_TOKEN: token } = process.env
  if (!url) return
  const { apiClient } = await import("../cli/api")
  const { result } = await apiClient(config).relay.save({ relay: { url, token } })
  if (result === "ok") return console.log(`  Relay: ${pc.bold(url)}\n`)
  const why = result === "refused" ? "does not let this box in" : "does not answer"
  console.log(pc.yellow(`  The relay ${url} ${why}. The box uses the public ones for now.\n`))
}

/**
 * Hosted box (ADR 0016): hands the claim token to the API, which verifies it and creates the
 * owner. Never issues a claim OTP; `sudo agentbox otp` stays as break glass.
 */
async function finishCloud(ctx: Ctx, opts: UpOptions) {
  await summary(ctx)
  // The server trusts the edge pinned in cloud.toml (key and endpoint id belong together).
  if (opts.trustedDevice && opts.trustedDevice !== ctx.cloud?.edge.endpointId)
    throw new Error(`--trusted-device does not match [edge] endpoint_id in ${CLOUD_TOML}`)
  if (!opts.claimToken || !existsSync(opts.claimToken)) {
    const { claimed } = (await fetch("http://127.0.0.1:7777/api/setup/status").then((r) =>
      r.json(),
    )) as { claimed: boolean }
    if (!claimed)
      throw new Error(
        "This hosted box is not claimed and has no claim token (break glass: sudo agentbox otp)",
      )
    console.log(`  Hosted box, already claimed.\n`)
    return
  }
  const cliToken = readFileSync("/run/agentbox/cli.token", "utf8").trim()
  const token = readFileSync(opts.claimToken, "utf8").trim()
  const res = await fetch("http://127.0.0.1:7777/api/cloud/claim", {
    method: "POST",
    headers: { authorization: `Bearer ${cliToken}`, "content-type": "application/json" },
    body: JSON.stringify({ token }),
  })
  const body = (await res.json().catch(() => ({}))) as {
    status?: "claimed" | "unchanged"
    email?: string
    error?: string
  }
  if (!res.ok) throw new Error(body.error ?? `claim failed (HTTP ${res.status})`)
  // Single use: the token is gone once the box accepted it.
  await rm(opts.claimToken, { force: true })
  const note = body.status === "unchanged" ? pc.dim(" (already claimed)") : ""
  console.log(`  Claimed for ${pc.bold(body.email ?? "the owner")} through Agentbox Cloud${note}\n`)
}

export const SERVICE_UNITS = [
  "agentbox-config.service",
  "agentbox-caddy.service",
  "agentbox-iroh.service",
  "agentbox-hermes.service",
  "agentbox-hermes-ui.service",
  "agentbox-paseo.service",
  "agentbox-kasmvnc.service",
  "agentbox-chrome.service",
  "agentbox-firewall.service",
]
