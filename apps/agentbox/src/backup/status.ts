import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { BackupStatus } from "@workspace/contract"
import { ageRecipient, newAgeIdentity, type SecretStore } from "@workspace/infra/secrets"

/** The box's own backup key (an age identity) in the secret store. */
export const BACKUP_KEY_REF = "backup.identity"

export const backupPaths = (dataDir: string) => {
  const dir = join(dataDir, "backups")
  return {
    /** root only (0700): the encrypted archives. */
    dir,
    staging: join(dir, ".staging"),
    restore: join(dir, ".restore"),
    /** The box key's public half, for backups while the config server is down. */
    recipient: join(dir, "recipient"),
    /** What the owner sees (0640 root:agentbox): written by `agentbox backup`, read by the server. */
    status: join(dataDir, "backup-status.json"),
  }
}

export type BackupRecord = Omit<BackupStatus, "nextAt">

export function readBackupRecord(file: string): BackupRecord | null {
  if (!existsSync(file)) return null
  try {
    return JSON.parse(readFileSync(file, "utf8")) as BackupRecord
  } catch {
    return null
  }
}

/** Public key backups are encrypted to; the key is made on first use (config server only). */
export async function backupRecipient(store: SecretStore) {
  if (!store.has(BACKUP_KEY_REF)) await store.set(BACKUP_KEY_REF, await newAgeIdentity(), "other")
  return { recipient: await ageRecipient(store.reveal(BACKUP_KEY_REF)) }
}
