import { randomBytes } from "node:crypto"
import { open, rename, rm } from "node:fs/promises"
import { dirname } from "node:path"

/**
 * Write, fsync, rename, fsync the directory: readers never see a partially written file, and
 * after a crash the path holds either the old or the new content. The temp file is removed on
 * failure (it may hold plaintext).
 */
export async function writeFileAtomic(path: string, data: string | Uint8Array, mode = 0o600) {
  const tmp = `${path}.${randomBytes(6).toString("hex")}.tmp`
  try {
    const file = await open(tmp, "wx", mode)
    try {
      await file.writeFile(data)
      await file.chmod(mode) // open() applies the umask
      await file.sync()
    } finally {
      await file.close()
    }
    await rename(tmp, path)
  } catch (err) {
    await rm(tmp, { force: true })
    throw err
  }
  const dir = await open(dirname(path), "r")
  try {
    await dir.sync()
  } finally {
    await dir.close()
  }
}
