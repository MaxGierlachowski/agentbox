import { Database } from "bun:sqlite"
import { existsSync, lstatSync, readFileSync, statSync } from "node:fs"
import { chmod, chown, mkdir, open, rename, rm, writeFile } from "node:fs/promises"
import { hostname } from "node:os"
import { dirname, join, relative } from "node:path"
import { decryptStream, encryptStream } from "@workspace/infra/secrets"
import { execOk } from "../exec"
import { type Entry, isSqlite, type Root, SQLITE_SIDECARS, walk } from "./plan"

/** Inside every archive, next to the trees (relative to /). */
export const MANIFEST = "agentbox-backup.json"

export interface Manifest {
  format: 1
  createdAt: string
  version: string
  hostname: string
  /** Roots the archive holds; a restore touches only these. */
  roots: string[]
}

/** Stops `unit`; returns how to start it again, or null to leave its root out of this backup. */
export type Pause = (unit: string) => Promise<(() => Promise<void>) | null>

const rel = (abs: string) => relative("/", abs)
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/**
 * Consistent copy of a SQLite database that may be open (online, like `.backup`). Running as
 * root, SQLite gives any -wal/-shm it creates the database owner; the copy gets owner and mode too.
 */
function snapshotSqlite(src: string, dest: string) {
  const db = new Database(src)
  try {
    db.run("PRAGMA busy_timeout = 10000")
    db.run("VACUUM INTO ?", [dest])
  } finally {
    db.close()
  }
}

async function sameOwnerAndMode(src: string, dest: string) {
  const st = statSync(src)
  await chown(dest, st.uid, st.gid)
  await chmod(dest, st.mode & 0o7777)
}

/** Copies entries (relative to /) into `staging` with owners, modes and times. */
async function copyInto(entries: Entry[], staging: string) {
  const list = join(staging, ".copy-list")
  await writeFile(list, entries.map((e) => `${rel(e.path)}\0`).join(""), { mode: 0o600 })
  await execOk([
    "bash",
    "-c",
    'set -o pipefail; tar -C / --null --no-recursion -T "$1" -cf - | tar -C "$2" -xpf -',
    "agentbox-backup",
    list,
    staging,
  ])
  await rm(list)
}

/**
 * Writes an age-encrypted, gzipped tar of `roots` to `out` (0600, atomically). SQLite databases
 * go in as online snapshots; roots with `pause` are copied while their unit is stopped.
 */
export async function writeArchive(o: {
  roots: Root[]
  out: string
  recipients: string[]
  /** Empty working directory on the same file system as `out`, root only. */
  staging: string
  version: string
  pause?: Pause
}): Promise<{ size: number; warnings: string[] }> {
  const warnings: string[] = []
  await rm(o.staging, { recursive: true, force: true })
  await mkdir(o.staging, { recursive: true, mode: 0o700 })
  const partial = `${o.out}.partial`
  try {
    const list: string[] = []
    const roots: string[] = []
    for (const root of o.roots) {
      if (!existsSync(root.path)) continue
      if (root.pause) {
        const resume = o.pause ? await o.pause(root.pause) : async () => {}
        if (!resume) {
          warnings.push(`${root.path} left out (in use)`)
          continue
        }
        let entries: Entry[]
        try {
          entries = walk(root)
          await copyInto(entries, o.staging)
        } finally {
          await resume()
        }
        list.push(...entries.map((e) => join(o.staging, e.path)))
      } else {
        // Sorted walk: a database comes right before its -wal/-shm, which the snapshot replaces.
        const skip = new Set<string>()
        for (const e of walk(root)) {
          if (skip.has(e.path)) continue
          if (await isSqlite(e)) {
            const copy = join(o.staging, e.path)
            try {
              await mkdir(dirname(copy), { recursive: true, mode: 0o700 })
              snapshotSqlite(e.path, copy)
              await sameOwnerAndMode(e.path, copy)
              for (const s of SQLITE_SIDECARS) skip.add(e.path + s)
              list.push(copy)
              continue
            } catch (err) {
              warnings.push(
                `${e.path}: no online snapshot (${(err as Error).message}), copied as is`,
              )
            }
          }
          list.push(e.path)
        }
      }
      roots.push(root.path)
    }

    const manifest: Manifest = {
      format: 1,
      createdAt: new Date().toISOString(),
      version: o.version,
      hostname: hostname(),
      roots,
    }
    await writeFile(join(o.staging, MANIFEST), JSON.stringify(manifest, null, 2), { mode: 0o600 })
    const listFile = join(o.staging, ".list")
    await writeFile(
      listFile,
      [join(o.staging, MANIFEST), ...list].map((p) => `${rel(p)}\0`).join(""),
      { mode: 0o600 },
    )

    // Exit 1 means a file changed while it was read (logs, live JSON): still a usable backup.
    const tar = Bun.spawn(
      [
        "tar",
        "-C",
        "/",
        "--null",
        "--no-recursion",
        "--ignore-failed-read",
        `--transform=s|^${escapeRe(rel(o.staging))}/||S`,
        "-T",
        listFile,
        "-czf",
        "-",
      ],
      { stdout: "pipe", stderr: "pipe" },
    )
    const stderr = new Response(tar.stderr).text()
    const encrypted = await encryptStream(tar.stdout, o.recipients)
    const fh = await open(partial, "wx", 0o600)
    let size = 0
    try {
      for await (const chunk of encrypted) {
        await fh.write(chunk)
        size += chunk.length
      }
      await fh.sync()
    } finally {
      await fh.close()
    }
    const code = await tar.exited
    if (code > 1)
      throw new Error(
        `tar exited with ${code}: ${(await stderr).trim().split("\n").slice(-3).join(" ")}`,
      )
    if (code === 1) warnings.push("some files changed while they were read")
    await rename(partial, o.out)
    return { size, warnings }
  } finally {
    await rm(partial, { force: true })
    await rm(o.staging, { recursive: true, force: true })
  }
}

/** Decrypts and unpacks `file` into the empty directory `into`; returns its manifest. */
export async function extractArchive(file: string, identities: string[], into: string) {
  await rm(into, { recursive: true, force: true })
  await mkdir(into, { recursive: true, mode: 0o700 })
  const plain = await decryptStream(Bun.file(file).stream(), identities)
  const tar = Bun.spawn(["tar", "-C", into, "-xzpf", "-"], { stdin: plain, stderr: "pipe" })
  const stderr = await new Response(tar.stderr).text()
  if ((await tar.exited) !== 0)
    throw new Error(`Could not unpack the backup: ${stderr.trim().split("\n").slice(-3).join(" ")}`)
  const path = join(into, MANIFEST)
  if (!existsSync(path)) throw new Error("Not an agentbox backup (no manifest)")
  const manifest = JSON.parse(readFileSync(path, "utf8")) as Manifest
  if (manifest.format !== 1) throw new Error(`Unknown backup format ${manifest.format}`)
  return manifest
}

const lexists = (p: string) => lstatSync(p, { throwIfNoEntry: false }) !== undefined

/**
 * Puts the unpacked trees in place. Per root the archive holds: what a backup would have taken but
 * the archive lacks is deleted (files made after the backup, stale SQLite -wal files); caches and
 * tool stores stay; then the archive's files are copied over with their owners and modes.
 */
export async function applyRestore(into: string, manifest: Manifest, roots: Root[]) {
  for (const root of roots) {
    if (!manifest.roots.includes(root.path)) continue
    const src = join(into, root.path)
    // A crafted archive could put a link here; only real directories are copied.
    if (!lstatSync(src, { throwIfNoEntry: false })?.isDirectory()) continue
    let removed: string | null = null
    for (const e of walk(root)) {
      if (removed && e.path.startsWith(`${removed}/`)) continue
      if (lexists(join(into, e.path))) continue
      await rm(e.path, { recursive: true, force: true })
      removed = e.path
    }
    await mkdir(root.path, { recursive: true })
    await execOk(["cp", "-a", "--remove-destination", `${src}/.`, `${root.path}/`])
  }
}
