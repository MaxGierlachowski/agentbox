// `agentbox update` (#16, ADR 0021): installs a signed release with the new binary's `agentbox up`,
// checks the box's health and, if it is not healthy in time, goes back to the previous binary and
// the database copy taken before the update.
import { createHash } from "node:crypto"
import { existsSync, realpathSync } from "node:fs"
import { mkdir, readdir, readFile, readlink, rename, rm, writeFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import pc from "picocolors"
import pkg from "../../package.json" with { type: "json" }
import { loadConfig } from "../config"
import { exec, execOk } from "../exec"
import { verifyFile } from "../minisign"
import { releaseBase, releaseKey } from "../release"
import { SERVICE_UNITS } from "./up"

export interface UpdateResult {
  outcome: "current" | "available" | "updated" | "rolled-back" | "failed"
  from: string
  to: string
  reason?: string
  at: string
}

export interface UpdateDeps {
  /** The running version. */
  current: string
  /** Release location: `<base>/v<version>/<file>`. */
  base: string
  /** Minisign public key line the release must be signed with. */
  key: string
  /** Release file of this machine, e.g. agentbox-linux-x64. */
  binary: string
  get: (url: string) => Promise<Uint8Array>
  /** Path of the binary the box runs now (the rollback target). */
  previous: () => string
  /** Puts the new binary in place; returns its path. */
  stage: (version: string, bin: Uint8Array) => Promise<string>
  backup: () => Promise<void>
  restore: () => Promise<void>
  /** Runs `<binary> up`; true when it exits 0. */
  up: (binary: string) => Promise<boolean>
  /** Null when the box runs `version` healthily, else why not. */
  health: (version: string) => Promise<string | null>
  log: (line: string) => void
}

const text = (b: Uint8Array) => new TextDecoder().decode(b)

/** GitHub's `…/releases/download` → `…/releases/latest/download`; a mirror has `<base>/latest/`. */
export const latestBase = (base: string) =>
  base.endsWith("/releases/download")
    ? base.replace(/\/download$/, "/latest/download")
    : `${base}/latest`

/** SHA256SUMS from `dir`, trusted only with a valid signature for `version` (any, for latest). */
async function signedSums(d: UpdateDeps, dir: string, version?: string) {
  const sums = await d.get(`${dir}/SHA256SUMS`)
  const comment = verifyFile(sums, text(await d.get(`${dir}/SHA256SUMS.minisig`)), d.key)
  const signed = comment.match(/\tversion:([^\s]+)$/)?.[1]
  if (!signed || (version && signed !== version))
    throw new Error(`SHA256SUMS in ${dir} is signed for ${signed ?? "no version"}, not ${version}`)
  return { sums: text(sums), version: signed }
}

export async function runUpdate(
  d: UpdateDeps,
  opts: { version?: string; check?: boolean } = {},
): Promise<UpdateResult> {
  if (!d.key)
    throw new Error("This build carries no release key (ADR 0020); update with install.sh instead")
  const explicit = opts.version?.replace(/^v/, "")
  const target = explicit ?? (await signedSums(d, latestBase(d.base))).version
  if (!/^\d+\.\d+\.\d+[0-9A-Za-z.+-]*$/.test(target) || target.includes(".."))
    throw new Error(`not a release version: ${target}`)
  const result = (outcome: UpdateResult["outcome"], reason?: string): UpdateResult => ({
    outcome,
    from: d.current,
    to: target,
    ...(reason ? { reason } : {}),
    at: new Date().toISOString(),
  })
  // Without --version the box only moves forward.
  if (target === d.current || (!explicit && Bun.semver.order(target, d.current) <= 0))
    return result("current")
  const dir = `${d.base}/v${target}`
  const { sums } = await signedSums(d, dir, target)
  const want = sums
    .split("\n")
    .map((l) => l.trim().split(/\s+/))
    .find(([, file]) => file === d.binary)?.[0]
  if (!want) throw new Error(`${d.binary} is not listed in SHA256SUMS of ${target}`)
  if (opts.check) return result("available")
  const bin = await d.get(`${dir}/${d.binary}`)
  if (createHash("sha256").update(bin).digest("hex") !== want)
    throw new Error(`checksum mismatch for ${d.binary} of ${target}`)
  d.log(`${target}: signature and sha256 ok`)

  const previous = d.previous()
  const path = await d.stage(target, bin)
  await d.backup()
  const reason = (await d.up(path)) ? await d.health(target) : `agentbox up ${target} failed`
  if (!reason) return result("updated")
  d.log(`${target} is not healthy (${reason}); rolling back to ${d.current}`)
  await d.restore()
  const back = (await d.up(previous))
    ? await d.health(d.current)
    : `agentbox up ${d.current} failed`
  return back ? result("failed", `${reason}; rollback: ${back}`) : result("rolled-back", reason)
}

/** Polls `check` until it passes and still passes after `settleMs` (restart loops fail). */
export async function waitHealthy(
  check: () => Promise<string | null>,
  {
    timeoutMs = 180_000,
    settleMs = 15_000,
    sleep = (ms: number) => Bun.sleep(ms),
    now = Date.now,
  }: {
    timeoutMs?: number
    settleMs?: number
    sleep?: (ms: number) => Promise<unknown>
    now?: () => number
  } = {},
) {
  const until = now() + timeoutMs
  let reason: string | null = "not checked"
  while (now() < until) {
    reason = await check()
    if (!reason) {
      await sleep(settleMs)
      reason = await check()
      if (!reason) return null
    }
    await sleep(2000)
  }
  return reason
}

// ---- the real box ---------------------------------------------------------------------------

const RELEASES = "/opt/agentbox/releases"
const UPDATE_DIR = "/var/lib/agentbox/update"
const DB = "/var/lib/agentbox/state/agentbox.db"
const DB_FILES = ["", "-wal", "-shm"]
const LOCK = "/run/lock/agentbox-update.lock"

const releaseBinary = (version: string) => `${RELEASES}/${version}/agentbox`

async function get(url: string) {
  if (url.startsWith("file://")) return new Uint8Array(await readFile(fileURLToPath(url)))
  const res = await fetch(url, { signal: AbortSignal.timeout(10 * 60_000) })
  if (!res.ok) throw new Error(`download failed: ${url} (HTTP ${res.status})`)
  return new Uint8Array(await res.arrayBuffer())
}

/** Every unit active, /healthz answering, and the config server running this version's binary. */
async function boxHealth(version: string) {
  const states = (await exec(["systemctl", "is-active", ...SERVICE_UNITS])).stdout
    .trim()
    .split("\n")
  const down = SERVICE_UNITS.filter((_, i) => states[i] !== "active")
  if (down.length) return `not active: ${down.join(", ")}`
  const ok = await fetch("http://127.0.0.1:7777/healthz", { signal: AbortSignal.timeout(3000) })
    .then((r) => r.ok)
    .catch(() => false)
  if (!ok) return "/healthz does not answer"
  const pid = (
    await exec(["systemctl", "show", "--property=MainPID", "--value", "agentbox-config.service"])
  ).stdout.trim()
  const exe = await readlink(`/proc/${pid}/exe`).catch(() => "")
  return exe === releaseBinary(version) ? null : `the config server runs ${exe || "nothing"}`
}

/** Copies the database (with its WAL) while the config server is stopped; `up` starts it again. */
async function copyDb(from: string, to: string) {
  await execOk(["systemctl", "stop", "agentbox-config.service"])
  for (const s of DB_FILES) await rm(`${to}${s}`, { force: true })
  for (const s of DB_FILES)
    if (existsSync(`${from}${s}`)) await execOk(["cp", "-a", `${from}${s}`, `${to}${s}`])
}

function hostDeps(listen: string): UpdateDeps {
  const base = releaseBase()
  const backup = `${UPDATE_DIR}/agentbox.db`
  return {
    current: pkg.version,
    base,
    key: releaseKey(base),
    binary: `agentbox-linux-${process.arch}`,
    get,
    previous: () => realpathSync("/opt/agentbox/current/agentbox"),
    stage: async (version, bin) => {
      const path = releaseBinary(version)
      await mkdir(dirname(path), { recursive: true, mode: 0o755 })
      await writeFile(`${path}.new`, bin, { mode: 0o755 })
      await rename(`${path}.new`, path)
      return path
    },
    backup: async () => {
      await mkdir(UPDATE_DIR, { recursive: true, mode: 0o700 })
      await copyDb(DB, backup)
    },
    restore: () => copyDb(backup, DB),
    up: async (binary) => {
      const r = await exec([binary, "up", "--listen", listen], {
        timeoutMs: 60 * 60_000,
        onLine: (l) => console.log(`    ${l}`),
      })
      return r.code === 0
    },
    health: (version) => waitHealthy(() => boxHealth(version)),
    log: (l) => console.log(`  ${l}`),
  }
}

/** Keeps the running release and the one before it. */
async function prune(keep: string[]) {
  for (const v of await readdir(RELEASES).catch(() => []))
    if (!keep.includes(v)) await rm(join(RELEASES, v), { recursive: true, force: true })
}

/** One update at a time; a lock left by a dead process is taken over. */
async function lock() {
  try {
    await writeFile(LOCK, String(process.pid), { flag: "wx" })
  } catch {
    const pid = Number(await readFile(LOCK, "utf8").catch(() => ""))
    if (pid && existsSync(`/proc/${pid}`)) throw new Error(`another update runs (pid ${pid})`)
    await writeFile(LOCK, String(process.pid))
  }
  return () => rm(LOCK, { force: true })
}

export async function update(opts: { version?: string; check: boolean; auto?: "on" | "off" }) {
  if (process.getuid?.() !== 0) throw new Error("Run as root: sudo agentbox update")
  if (opts.auto) {
    const on = opts.auto === "on"
    await execOk(["systemctl", on ? "enable" : "disable", "--now", "agentbox-update.timer"])
    console.log(`${pc.green("✔")} Daily updates ${on ? "on" : "off"} (agentbox-update.timer)`)
    return
  }
  if (!existsSync("/opt/agentbox/current/agentbox"))
    throw new Error("No installed agentbox in /opt/agentbox/current: install with install.sh")
  const unlock = await lock()
  try {
    const d = hostDeps(loadConfig("production").listen)
    console.log(`\n${pc.bold("agentbox update")} from ${d.current}\n`)
    const previous = basename(dirname(d.previous()))
    const r = await runUpdate(d, opts)
    if (r.outcome === "current") return console.log(`${pc.green("✔")} ${r.from} is up to date`)
    if (r.outcome === "available")
      return console.log(`${r.to} is available (signature ok): sudo agentbox update`)
    await mkdir(UPDATE_DIR, { recursive: true, mode: 0o700 })
    await writeFile(`${UPDATE_DIR}/last.json`, `${JSON.stringify(r, null, 2)}\n`)
    if (r.outcome === "updated") {
      await prune([r.to, previous])
      console.log(`\n${pc.green("✔")} Updated ${r.from} → ${r.to}`)
      return
    }
    throw new Error(
      r.outcome === "rolled-back"
        ? `${r.to} was not healthy (${r.reason}); rolled back to ${r.from}`
        : `${r.to} failed and so did the rollback: ${r.reason}. Run \`sudo agentbox up\` and \`agentbox doctor\``,
    )
  } finally {
    await unlock()
  }
}
