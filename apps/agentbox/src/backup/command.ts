import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { mkdir, rm } from "node:fs/promises"
import { join } from "node:path"
import { parseAgeIdentities, SecretStore } from "@workspace/infra/secrets"
import pc from "picocolors"
import pkg from "../../package.json" with { type: "json" }
import { AGENT_USER } from "../agent"
import { apiClient } from "../cli/api"
import { type Config, loadConfig, paths } from "../config"
import { systemctl, writeIfChanged } from "../host/system"
import { applyRestore, extractArchive, type Pause, writeArchive } from "./archive"
import { backupName, ROOTS, rotate } from "./plan"
import { BACKUP_KEY_REF, type BackupRecord, backupPaths, readBackupRecord } from "./status"

/**
 * Off-box copies get the finished, encrypted file. None exists yet (#17 keeps backups on the box);
 * an S3 or another-box target implements this and is added to UPLOADERS.
 */
export interface BackupUploader {
  name: string
  upload(file: string): Promise<void>
}
export const UPLOADERS: BackupUploader[] = []

const MB = 1024 * 1024
const mb = (n: number) => `${Math.max(1, Math.round(n / MB))} MB`

function requireRoot(cmd: string) {
  if (process.getuid?.() !== 0) throw new Error(`Run as root: sudo agentbox ${cmd}`)
}

/** The box key's public half from the config server (which keeps the key); cached for later. */
async function boxRecipient(config: Config, cache: string) {
  try {
    const { recipient } = await apiClient(config).admin.backupRecipient()
    await writeIfChanged(cache, `${recipient}\n`, { mode: 0o600 })
    return recipient
  } catch (err) {
    if (existsSync(cache)) return readFileSync(cache, "utf8").trim()
    throw new Error(`Cannot get the backup key from agentbox: ${(err as Error).message}`)
  }
}

const archives = (dir: string) =>
  existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith(".tar.gz.age")) : []

async function writeRecord(file: string, record: BackupRecord) {
  await writeIfChanged(file, `${JSON.stringify(record, null, 2)}\n`, {
    mode: 0o640,
    owner: "root",
    group: "agentbox",
  })
}

/** `agentbox backup --now`: snapshot, encrypt, rotate, record (the timer runs this nightly). */
export async function backupNow() {
  requireRoot("backup --now")
  const config = loadConfig("production")
  const p = backupPaths(config.dataDir)
  await mkdir(p.dir, { recursive: true, mode: 0o700 })
  const previous = readBackupRecord(p.status)
  const ownerKey = config.backupRecipients.length > 0
  try {
    const recipients = [await boxRecipient(config, p.recipient), ...config.backupRecipients]
    // The browser is stopped for the seconds its profile takes to copy (a clean CDP close flushes
    // cookies), unless someone is signing in through it right now.
    const pause: Pause = async (unit) => {
      if (existsSync(paths(config).browserLock)) return null
      if ((await systemctl("is-active", "--quiet", unit)).code !== 0) return async () => {}
      await systemctl("stop", unit)
      return async () => {
        await systemctl("start", unit)
      }
    }
    const out = join(p.dir, backupName(new Date()))
    const { size, warnings } = await writeArchive({
      roots: ROOTS,
      out,
      recipients,
      staging: p.staging,
      version: pkg.version,
      pause,
    })
    for (const name of rotate(archives(p.dir)).drop) await rm(join(p.dir, name), { force: true })
    for (const u of UPLOADERS)
      await u.upload(out).catch((err) => warnings.push(`${u.name}: ${(err as Error).message}`))
    const kept = archives(p.dir)
    await writeRecord(p.status, {
      lastAt: new Date().toISOString(),
      lastSize: size,
      count: kept.length,
      totalSize: kept.reduce((sum, n) => sum + statSync(join(p.dir, n)).size, 0),
      ownerKey,
      error: null,
      warnings,
    })
    console.log(`${pc.green("✔")} Backup written: ${out} (${mb(size)}), ${kept.length} kept`)
    for (const w of warnings) console.log(pc.yellow(`  ! ${w}`))
  } catch (err) {
    await writeRecord(p.status, {
      lastAt: null,
      lastSize: null,
      count: archives(p.dir).length,
      totalSize: 0,
      warnings: [],
      ...previous,
      ownerKey,
      error: { at: new Date().toISOString(), message: (err as Error).message },
    })
    throw err
  }
}

/** `agentbox backup`: what is on the box. */
export async function backupList() {
  requireRoot("backup")
  const p = backupPaths(loadConfig("production").dataDir)
  const names = archives(p.dir).sort()
  console.log(`Backups in ${p.dir} (age-encrypted; 7 daily and 4 weekly are kept):`)
  for (const n of names) console.log(`  ${n}  ${mb(statSync(join(p.dir, n)).size)}`)
  if (!names.length) console.log("  none yet: sudo agentbox backup --now")
  const error = readBackupRecord(p.status)?.error
  if (error) console.log(pc.yellow(`  Last attempt failed (${error.at}): ${error.message}`))
}

/** The box key from the secret store (root reads it; only the config server writes the store). */
async function boxIdentity(secretsDir: string) {
  const store = new SecretStore(secretsDir)
  if (!existsSync(join(secretsDir, "identity")))
    throw new Error("No backup key on this box: pass --identity <age identity file>")
  await store.openUnattended()
  if (!store.has(BACKUP_KEY_REF))
    throw new Error("No backup key on this box: pass --identity <age identity file>")
  return store.reveal(BACKUP_KEY_REF)
}

/** Units a restore stops; `agentbox up` starts them again. The firewall stays up. */
const STOP = [
  "agentbox-backup.timer",
  "agentbox-config.service",
  "agentbox-caddy.service",
  "agentbox-iroh.service",
  "agentbox-hermes.service",
  "agentbox-hermes-ui.service",
  "agentbox-paseo.service",
  "agentbox-chrome.service",
  "agentbox-kasmvnc.service",
]

/** `agentbox restore <file>`: unpack, stop, put back, `agentbox up` (ownership, config, start). */
export async function restore(file: string, o: { yes: boolean; identity?: string }) {
  requireRoot("restore")
  const config = loadConfig("production")
  const p = backupPaths(config.dataDir)
  const path = existsSync(file) ? file : join(p.dir, file)
  if (!existsSync(path)) throw new Error(`No such backup: ${file}`)
  const identities = o.identity
    ? parseAgeIdentities(readFileSync(o.identity, "utf8"))
    : [await boxIdentity(paths(config).secrets)]
  if (!identities.length) throw new Error(`No AGE-SECRET-KEY in ${o.identity}`)

  console.log(`\n${pc.bold("agentbox restore")} ${path}`)
  const manifest = await extractArchive(path, identities, p.restore).catch(async (err) => {
    await rm(p.restore, { recursive: true, force: true })
    throw err
  })
  try {
    console.log(
      `  Backup of ${manifest.hostname} from ${manifest.createdAt} (agentbox ${manifest.version}).`,
    )
    console.log(
      pc.red(
        "  This stops agentbox and its agents and replaces the box's data, config and agents' home with it.",
      ),
    )
    if (!o.yes) {
      const answer = prompt("Type yes to continue:")
      if (answer?.trim().toLowerCase() !== "yes") throw new Error("Cancelled, nothing changed")
    }
    await systemctl("stop", ...STOP)
    // Paseo's agents outlive their unit; nothing may write into the agents' home now.
    const { killUser } = await import("../host/uninstall")
    await killUser(AGENT_USER)
    console.log(`  ${pc.green("✔")} Services stopped`)
    await applyRestore(p.restore, manifest, ROOTS)
    console.log(`  ${pc.green("✔")} Files restored (${manifest.roots.length} trees)`)
  } finally {
    await rm(p.restore, { recursive: true, force: true })
  }
  // Re-applies ownership (ADR 0019) and config, and starts everything, in the restored listen mode.
  const listen = loadConfig("production").listen
  const up = Bun.spawn(["/usr/local/bin/agentbox", "up", "--listen", listen], {
    stdio: ["inherit", "inherit", "inherit"],
  })
  if ((await up.exited) !== 0) throw new Error("agentbox up failed after the restore; run it again")
}
