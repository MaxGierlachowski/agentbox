import { Database } from "bun:sqlite"
import { afterEach, beforeEach, expect, test } from "bun:test"
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { AGE_HEADER, ageRecipient, newAgeIdentity, SecretStore } from "@workspace/infra/secrets"
import { backupCheck } from "../system/service"
import { applyRestore, extractArchive, writeArchive } from "./archive"
import { backupName, backupTime, ROOTS, rotate, walk } from "./plan"
import { BACKUP_KEY_REF, backupRecipient } from "./status"

let tmp: string
let roots: typeof ROOTS
const at = (p: string) => join(tmp, p)
const put = (p: string, content = p) => {
  mkdirSync(dirname(at(p)), { recursive: true })
  writeFileSync(at(p), content)
}

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "agentbox-backup-"))
  roots = ROOTS.map((r) => ({ ...r, path: at(r.path) }))
})
afterEach(() => rm(tmp, { recursive: true, force: true }))

/** Files and links of a root that a backup takes, relative to it. */
const selected = (path: string) =>
  walk(roots.find((r) => r.path === at(path)) as (typeof roots)[number])
    .filter((e) => e.type !== "dir")
    .map((e) => e.path.slice(at(path).length + 1))

test("selection keeps state and leaves out caches, logs, dependencies and tool stores", () => {
  for (const p of [
    ".hermes/SOUL.md",
    ".hermes/memories/MEMORY.md",
    ".hermes/tools/node/bin/node",
    ".hermes/installs/gen-1/lib.py",
    ".hermes/logs/agent.log",
    ".hermes/image_cache/a.png",
    ".paseo/agents/a1.json",
    ".paseo/daemon.log",
    ".cache/uv/x",
    ".claude-accounts/default/.credentials.json",
    "work/app/src/cache/index.ts",
    "work/app/node_modules/react/index.js",
    "work/app/logs/keep.txt",
  ])
    put(`home/agentbox/${p}`)
  expect(selected("/home/agentbox")).toEqual([
    ".claude-accounts/default/.credentials.json",
    ".hermes/SOUL.md",
    ".hermes/memories/MEMORY.md",
    ".paseo/agents/a1.json",
    "work/app/logs/keep.txt",
    "work/app/src/cache/index.ts",
  ])

  for (const p of [
    "Default/Cookies",
    "Default/Cache/data_0",
    "Default/Code Cache/js/x",
    "Local State",
  ])
    put(`var/lib/agentbox/chrome-profile/${p}`)
  symlinkSync("host-123", at("var/lib/agentbox/chrome-profile/SingletonLock"))
  expect(selected("/var/lib/agentbox/chrome-profile")).toEqual(["Default/Cookies", "Local State"])
  expect(roots.find((r) => r.pause)?.pause).toBe("agentbox-chrome.service")
})

test("rotation keeps the newest per day for 7 days and per week for 4 weeks", () => {
  const names: string[] = []
  for (let d = new Date("2026-10-01T03:00:00Z"); d <= new Date("2026-12-07T03:00:00Z"); ) {
    names.push(backupName(d))
    d = new Date(d.getTime() + 86400_000)
  }
  names.push(backupName(new Date("2026-12-07T15:30:00Z")), "recipient", "x.tar.gz.age.partial")
  expect(backupTime(backupName(new Date("2026-12-07T15:30:00Z")))?.toISOString()).toBe(
    "2026-12-07T15:30:00.000Z",
  )
  const { keep, drop } = rotate(names)
  expect(keep.sort()).toEqual([
    // Weekly: the newest of the weeks of Nov 16 and Nov 23 (Sundays); later weeks are in the daily set.
    "agentbox-20261122-030000.tar.gz.age",
    "agentbox-20261129-030000.tar.gz.age",
    "agentbox-20261201-030000.tar.gz.age",
    "agentbox-20261202-030000.tar.gz.age",
    "agentbox-20261203-030000.tar.gz.age",
    "agentbox-20261204-030000.tar.gz.age",
    "agentbox-20261205-030000.tar.gz.age",
    "agentbox-20261206-030000.tar.gz.age",
    "agentbox-20261207-153000.tar.gz.age",
  ])
  expect(drop).toContain("agentbox-20261207-030000.tar.gz.age")
  expect(drop).not.toContain("recipient")
  expect(keep.length + drop.length).toBe(names.length - 2)
})

test("round trip: encrypted to box and owner key, SQLite snapshot, restore reverts changes", async () => {
  put("etc/agentbox/config.toml", 'listen = "lan"\n')
  put("home/agentbox/.hermes/SOUL.md", "before")
  put("home/agentbox/.hermes/tools/big", "tool store")
  put("var/lib/agentbox/chrome-profile/Default/Cookies", "cookie jar")
  // An open WAL database with writes not yet checkpointed into the main file.
  const dbPath = at("home/agentbox/.hermes/state.db")
  const live = new Database(dbPath)
  live.run("PRAGMA journal_mode = WAL")
  live.run("CREATE TABLE s (v TEXT)")
  live.run("INSERT INTO s VALUES ('session-1')")
  expect(existsSync(`${dbPath}-wal`)).toBe(true)

  const box = await newAgeIdentity()
  const owner = await newAgeIdentity()
  const paused: string[] = []
  const out = at("backups/b.tar.gz.age")
  mkdirSync(dirname(out))
  const { size } = await writeArchive({
    roots,
    out,
    recipients: [await ageRecipient(box), await ageRecipient(owner)],
    staging: at("backups/.staging"),
    version: "test",
    pause: async (unit) => {
      paused.push(unit)
      return async () => void paused.push(`${unit}:resumed`)
    },
  })
  expect(paused).toEqual(["agentbox-chrome.service", "agentbox-chrome.service:resumed"])
  expect(size).toBeGreaterThan(100)
  expect(readFileSync(out).subarray(0, AGE_HEADER.length).toString()).toBe(AGE_HEADER)
  expect(readFileSync(out).includes("before")).toBe(false)
  expect(existsSync(at("backups/.staging"))).toBe(false)

  // Changes after the backup.
  live.run("INSERT INTO s VALUES ('session-2')")
  live.close()
  put("home/agentbox/.hermes/SOUL.md", "after")
  put("home/agentbox/.hermes/new.md", "made later")
  put("home/agentbox/.hermes/tools/big", "updated tool store")

  await expect(extractArchive(out, [await newAgeIdentity()], at("restore"))).rejects.toThrow()
  const manifest = await extractArchive(out, [owner], at("restore"))
  expect(manifest.roots).toEqual(
    ["etc/agentbox", "var/lib/agentbox/chrome-profile", "home/agentbox"].map((p) => at(p)),
  )
  expect(existsSync(at("restore").concat(at("home/agentbox/.hermes/state.db-wal")))).toBe(false)
  await applyRestore(at("restore"), manifest, roots)

  expect(readFileSync(at("home/agentbox/.hermes/SOUL.md"), "utf8")).toBe("before")
  expect(existsSync(at("home/agentbox/.hermes/new.md"))).toBe(false)
  expect(existsSync(`${dbPath}-wal`)).toBe(false)
  // Tool stores are not in backups and survive a restore.
  expect(readFileSync(at("home/agentbox/.hermes/tools/big"), "utf8")).toBe("updated tool store")
  expect(readFileSync(at("var/lib/agentbox/chrome-profile/Default/Cookies"), "utf8")).toBe(
    "cookie jar",
  )
  const db = new Database(dbPath, { readonly: true })
  expect(db.query("SELECT v FROM s").all()).toEqual([{ v: "session-1" }])
  db.close()
})

test("a root whose unit cannot pause is left out, and a restore leaves it alone", async () => {
  put("var/lib/agentbox/chrome-profile/Default/Cookies", "jar")
  put("etc/agentbox/config.toml", "x")
  const box = await newAgeIdentity()
  const out = at("b.age")
  const { warnings } = await writeArchive({
    roots,
    out,
    recipients: [await ageRecipient(box)],
    staging: at(".staging"),
    version: "test",
    pause: async () => null,
  })
  expect(warnings).toEqual([`${at("var/lib/agentbox/chrome-profile")} left out (in use)`])
  const manifest = await extractArchive(out, [box], at("restore"))
  put("var/lib/agentbox/chrome-profile/Default/Cookies", "newer jar")
  await applyRestore(at("restore"), manifest, roots)
  expect(readFileSync(at("var/lib/agentbox/chrome-profile/Default/Cookies"), "utf8")).toBe(
    "newer jar",
  )
})

test("the box key is made once in the secret store; only its public half leaves it", async () => {
  const store = new SecretStore(at("secrets"), 10)
  await store.openUnattended()
  const first = await backupRecipient(store)
  expect(first.recipient).toMatch(/^age1/)
  expect(await backupRecipient(store)).toEqual(first)
  expect(await ageRecipient(store.reveal(BACKUP_KEY_REF))).toBe(first.recipient)
})

test("doctor warns about a missing, failed or stale backup", () => {
  const now = Date.parse("2026-12-07T12:00:00Z")
  const b = {
    lastAt: "2026-12-07T03:10:00.000Z",
    lastSize: 180 * 1024 * 1024,
    count: 7,
    totalSize: 0,
    ownerKey: false,
    error: null,
    warnings: [],
    nextAt: "2026-12-08T03:40:00.000Z",
  }
  expect(backupCheck(b, now)).toEqual({
    id: "backup",
    level: "ok",
    message: "Last backup 2026-12-07 03:10 UTC (180 MB), 7 kept",
  })
  expect(backupCheck({ ...b, lastAt: null }, now).level).toBe("warn")
  expect(backupCheck({ ...b, error: { at: b.lastAt, message: "disk full" } }, now).message).toBe(
    "Last backup failed: disk full",
  )
  expect(backupCheck(b, now + 3 * 86400_000).level).toBe("warn")
  expect(backupCheck({ ...b, nextAt: null }, now).message).toContain("timer off")
})
