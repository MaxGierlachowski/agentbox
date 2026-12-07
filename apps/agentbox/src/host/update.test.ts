import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { generateKeys, signFile } from "../minisign"
import { latestBase, runUpdate, type UpdateDeps, waitHealthy } from "./update"

const BASE = "https://example.org/releases/download"
const keys = generateKeys()
const BIN = "agentbox-linux-x64"

/** A release location with signed releases; `files` can be tampered with per test. */
function mirror(versions: string[], latest?: string) {
  const files = new Map<string, Uint8Array>()
  const add = (dir: string, version: string) => {
    const bin = Buffer.from(`binary ${version}`)
    const sums = Buffer.from(`${createHash("sha256").update(bin).digest("hex")}  ${BIN}\n`)
    files.set(`${dir}/${BIN}`, bin)
    files.set(`${dir}/SHA256SUMS`, sums)
    const comment = `timestamp:1\tfile:SHA256SUMS\tversion:${version}`
    files.set(`${dir}/SHA256SUMS.minisig`, Buffer.from(signFile(sums, keys.secretKey, comment)))
  }
  for (const v of versions) add(`${BASE}/v${v}`, v)
  if (latest) add(latestBase(BASE), latest)
  return files
}

/** A box in memory: which binary runs, its database, and what each version's `up` does. */
function fakeBox(
  files: Map<string, Uint8Array>,
  opts: { broken?: string[]; unhealthy?: string[] } = {},
) {
  const box = { running: "/rel/1.0.0/agentbox", db: "v1-data", backup: "", calls: [] as string[] }
  const version = (path: string) => path.split("/")[2] as string
  const deps: UpdateDeps = {
    current: "1.0.0",
    base: BASE,
    key: keys.publicKey,
    binary: BIN,
    get: async (url) => {
      const f = files.get(url)
      if (!f) throw new Error(`404 ${url}`)
      return f
    },
    previous: () => box.running,
    stage: async (v) => {
      box.calls.push(`stage ${v}`)
      return `/rel/${v}/agentbox`
    },
    backup: async () => {
      box.calls.push("backup")
      box.backup = box.db
    },
    restore: async () => {
      box.calls.push("restore")
      box.db = box.backup
    },
    up: async (path) => {
      const v = version(path)
      box.calls.push(`up ${v}`)
      box.running = path
      box.db = `v${v[0]}-migrated:${box.db}`
      return !opts.broken?.includes(v)
    },
    health: async (v) => {
      box.calls.push(`health ${v}`)
      if (version(box.running) !== v) return `runs ${box.running}`
      return opts.unhealthy?.includes(v) ? "not active: agentbox-hermes.service" : null
    },
    log: () => {},
  }
  return { box, deps }
}

describe("runUpdate", () => {
  test("installs the latest signed release with its own `up` after a database copy", async () => {
    const { box, deps } = fakeBox(mirror(["2.0.0"], "2.0.0"))
    const r = await runUpdate(deps)
    expect(r).toMatchObject({ outcome: "updated", from: "1.0.0", to: "2.0.0" })
    expect(box.calls).toEqual(["stage 2.0.0", "backup", "up 2.0.0", "health 2.0.0"])
    expect(box.running).toBe("/rel/2.0.0/agentbox")
  })

  test("an unhealthy release rolls back to the previous binary and the database copy", async () => {
    const { box, deps } = fakeBox(mirror(["2.0.0"]), { unhealthy: ["2.0.0"] })
    const r = await runUpdate(deps, { version: "2.0.0" })
    expect(r).toMatchObject({ outcome: "rolled-back", to: "2.0.0" })
    expect(r.reason).toContain("agentbox-hermes.service")
    expect(box.calls).toEqual([
      "stage 2.0.0",
      "backup",
      "up 2.0.0",
      "health 2.0.0",
      "restore",
      "up 1.0.0",
      "health 1.0.0",
    ])
    expect(box.running).toBe("/rel/1.0.0/agentbox")
    // The rollback's own `up` runs on the restored data, not on what 2.0.0 migrated.
    expect(box.db).toBe("v1-migrated:v1-data")
  })

  test("a failing `up` rolls back without waiting for health", async () => {
    const { box, deps } = fakeBox(mirror(["2.0.0"]), { broken: ["2.0.0"] })
    const r = await runUpdate(deps, { version: "v2.0.0" })
    expect(r).toMatchObject({ outcome: "rolled-back", reason: "agentbox up 2.0.0 failed" })
    expect(box.calls).not.toContain("health 2.0.0")
  })

  test("a failed rollback is reported as failed", async () => {
    const { deps } = fakeBox(mirror(["2.0.0"]), { broken: ["2.0.0", "1.0.0"] })
    const r = await runUpdate(deps, { version: "2.0.0" })
    expect(r.outcome).toBe("failed")
    expect(r.reason).toBe("agentbox up 2.0.0 failed; rollback: agentbox up 1.0.0 failed")
  })

  test("nothing changes unless signature, version and checksum hold", async () => {
    const tampered = mirror(["2.0.0"])
    tampered.set(`${BASE}/v2.0.0/${BIN}`, Buffer.from("evil"))
    const a = fakeBox(tampered)
    await expect(runUpdate(a.deps, { version: "2.0.0" })).rejects.toThrow("checksum mismatch")

    // A validly signed older SHA256SUMS served as 3.0.0.
    const replayed = mirror(["2.0.0", "3.0.0"])
    for (const f of ["SHA256SUMS", "SHA256SUMS.minisig", BIN])
      replayed.set(`${BASE}/v3.0.0/${f}`, replayed.get(`${BASE}/v2.0.0/${f}`) as Uint8Array)
    const b = fakeBox(replayed)
    await expect(runUpdate(b.deps, { version: "3.0.0" })).rejects.toThrow("signed for 2.0.0")

    const c = fakeBox(mirror(["2.0.0"]))
    c.deps.key = generateKeys().publicKey
    await expect(runUpdate(c.deps, { version: "2.0.0" })).rejects.toThrow("another key")

    await expect(runUpdate(c.deps, { version: "../../etc" })).rejects.toThrow("not a release")

    const d = fakeBox(mirror(["2.0.0"]))
    d.deps.key = ""
    await expect(runUpdate(d.deps, { version: "2.0.0" })).rejects.toThrow("no release key")
    for (const x of [a, b, c, d]) expect(x.box.calls).toEqual([])
  })

  test("latest never downgrades; --version may; --check only looks", async () => {
    const files = mirror(["0.9.0", "2.0.0"], "0.9.0")
    expect((await runUpdate(fakeBox(files).deps)).outcome).toBe("current")
    expect((await runUpdate(fakeBox(files).deps, { version: "1.0.0" })).outcome).toBe("current")
    expect((await runUpdate(fakeBox(files).deps, { version: "0.9.0" })).outcome).toBe("updated")
    const checked = fakeBox(files)
    const r = await runUpdate(checked.deps, { version: "2.0.0", check: true })
    expect(r.outcome).toBe("available")
    expect(checked.box.calls).toEqual([])
  })
})

test("latestBase: GitHub's latest-release path, else <base>/latest", () => {
  expect(latestBase(BASE)).toBe("https://example.org/releases/latest/download")
  expect(latestBase("file:///srv/rel")).toBe("file:///srv/rel/latest")
})

test("waitHealthy: healthy only if it stays healthy; gives up after the timeout", async () => {
  let t = 0
  const clock = {
    sleep: async (ms: number) => {
      t += ms
    },
    now: () => t,
  }
  const flapping = [null, "not active: agentbox-paseo.service", null, null]
  expect(await waitHealthy(async () => flapping.shift() ?? null, clock)).toBeNull()
  expect(t).toBe(15_000 + 2_000 + 15_000)
  t = 0
  expect(await waitHealthy(async () => "down", { ...clock, timeoutMs: 10_000 })).toBe("down")
})
