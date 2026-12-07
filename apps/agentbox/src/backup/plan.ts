import { lstatSync, readdirSync } from "node:fs"
import { join } from "node:path"

/**
 * A tree that goes into a backup. Paths in `skip`/`skipDirs` are relative to `path`. Caches,
 * logs, dependency folders and installed tool stores are left out: `agentbox up` rebuilds them.
 */
export interface Root {
  path: string
  /** Entries (files, directories, links) left out. */
  skip?: RegExp[]
  /** Directories left out. */
  skipDirs?: RegExp[]
  /** Copied while this unit is stopped (the browser: Chrome's stores are unsafe to copy live). */
  pause?: string
}

const JUNK = /(^|\/)(node_modules|__pycache__|\.venv)$/
const CACHE = /(^|\/)[^/]*cache[^/]*$/i
const LOGS = /(^|\/)logs$|\.log(\.\d+)?$/

export const ROOTS: Root[] = [
  { path: "/etc/agentbox" },
  // Database (online snapshot), secret store, iroh identity and allow list. Not caddy/ or cache/.
  { path: "/var/lib/agentbox/state" },
  { path: "/var/lib/agentbox/secrets" },
  { path: "/var/lib/agentbox/iroh" },
  { path: "/var/lib/agentbox/iroh-access" },
  { path: "/var/lib/agentbox/hermes-ui", skip: [/^tmp$/, LOGS], skipDirs: [CACHE] },
  {
    path: "/var/lib/agentbox/chrome-profile",
    // Singleton* are the running browser's locks; the rest is downloaded or rebuilt by Chrome.
    skip: [/^Singleton/, /(^|\/)(Crashpad|Safe Browsing|BrowserMetrics|optimization_guide_\w+)$/],
    skipDirs: [CACHE],
    pause: "agentbox-chrome.service",
  },
  {
    // HERMES_HOME (sessions, memories, SOUL, skills, config), PASEO_HOME, Claude and git CLI
    // sign-ins, SSH keys, repos. Not Hermes' tool store and dependency environments (~2 GB).
    // Inside work/ (the user's repos) only dependency folders are left out.
    path: "/home/agentbox",
    skip: [JUNK, /^\.hermes\/(tools|installs)$/, /^(?!work\/)(.*\/)?logs$/, /^(?!work\/).*\.log$/],
    skipDirs: [/^(?!work\/)(.*\/)?[^/]*cache[^/]*$/i],
  },
]

export interface Entry {
  path: string
  type: "dir" | "file" | "link"
  size: number
}

/** What of `root` goes into a backup, parents before children. A missing root yields []. */
export function walk(root: Root): Entry[] {
  const out: Entry[] = []
  const visit = (abs: string, rel: string) => {
    let st: ReturnType<typeof lstatSync>
    try {
      st = lstatSync(abs)
    } catch {
      return // gone meanwhile
    }
    const type = st.isDirectory()
      ? "dir"
      : st.isFile()
        ? "file"
        : st.isSymbolicLink()
          ? "link"
          : null
    if (!type) return // sockets, fifos
    if (rel && root.skip?.some((r) => r.test(rel))) return
    if (rel && type === "dir" && root.skipDirs?.some((r) => r.test(rel))) return
    out.push({ path: abs, type, size: type === "file" ? st.size : 0 })
    if (type !== "dir") return
    let names: string[] = []
    try {
      names = readdirSync(abs).sort()
    } catch {}
    for (const name of names) visit(join(abs, name), rel ? `${rel}/${name}` : name)
  }
  visit(root.path, "")
  return out
}

export const SQLITE_SIDECARS = ["-wal", "-shm", "-journal"]

/** True for SQLite database files (by their header), which need an online snapshot. */
export async function isSqlite(e: Entry) {
  if (e.type !== "file" || e.size < 100) return false
  const head = await Bun.file(e.path)
    .slice(0, 16)
    .text()
    .catch(() => "") // gone meanwhile
  return head === "SQLite format 3\0"
}

// ---- names and rotation ----------------------------------------------------------------------

const NAME = /^agentbox-(\d{8})-(\d{6})\.tar\.gz\.age$/

export function backupName(at: Date) {
  const iso = at.toISOString() // 2026-12-07T03:12:45.123Z
  return `agentbox-${iso.slice(0, 10).replaceAll("-", "")}-${iso.slice(11, 19).replaceAll(":", "")}.tar.gz.age`
}

export function backupTime(name: string): Date | null {
  const m = name.match(NAME)
  if (!m) return null
  const [d, t] = [m[1] as string, m[2] as string]
  return new Date(
    `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}T${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4)}Z`,
  )
}

/** Monday (UTC) of the week `d` falls in, as YYYY-MM-DD. */
const weekOf = (d: Date) => {
  const monday = new Date(d)
  monday.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7))
  return monday.toISOString().slice(0, 10)
}

/**
 * Which backups stay: the newest of each of the last `daily` days that have one, plus the newest
 * of each of the last `weekly` weeks. Everything else (and nothing that isn't a backup) goes.
 */
export function rotate(names: string[], daily = 7, weekly = 4) {
  const backups = names
    .map((name) => ({ name, at: backupTime(name) }))
    .filter((b): b is { name: string; at: Date } => b.at !== null)
    .sort((a, b) => b.at.getTime() - a.at.getTime())
  const keep = new Set<string>()
  const newestPer = (key: (d: Date) => string, count: number) => {
    const seen = new Set<string>()
    for (const b of backups) {
      const k = key(b.at)
      if (seen.has(k)) continue
      if (seen.size === count) break
      seen.add(k)
      keep.add(b.name)
    }
  }
  newestPer((d) => d.toISOString().slice(0, 10), daily)
  newestPer(weekOf, weekly)
  return { keep: [...keep], drop: backups.map((b) => b.name).filter((n) => !keep.has(n)) }
}
