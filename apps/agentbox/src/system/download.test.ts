import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { mkdirSync } from "node:fs"
import { chmod, mkdir, mkdtemp, readdir, rm, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { loadConfig } from "../config"
import { downloadStream } from "./download"
import { NotAnArchive, restore } from "./restore"

const { signal } = new AbortController()

function chats(dir: string, content: string) {
  mkdirSync(dir, { recursive: true })
  const db = new Database(join(dir, "state.db"))
  db.run("CREATE TABLE messages (content TEXT)")
  db.run("INSERT INTO messages VALUES (?)", [content])
  db.close()
}

function read(dir: string) {
  const db = new Database(join(dir, "state.db"), { readonly: true })
  const row = db.query("SELECT content FROM messages").get() as { content: string }
  db.close()
  return row.content
}

test("a download holds work, assistants and chats but no keys, and comes back on a new box", async () => {
  const home = await mkdtemp(join(tmpdir(), "download-"))
  const files = [
    "work/app/index.ts",
    "work/app/node_modules/x/index.js",
    ".hermes/SOUL.md",
    ".hermes/.env",
    ".hermes/auth.json",
    ".hermes/skills/mine/SKILL.md",
    ".hermes/skills/agentbox/agentbox-help/SKILL.md",
    ".hermes/profiles/reviewer/memories/MEMORY.md",
  ]
  for (const file of files) await Bun.write(join(home, file), "x")
  await symlink("index.ts", join(home, "work/app/link.ts"))
  await Bun.write(join(home, "work/fixed/a.txt"), "x")
  await chmod(join(home, "work/fixed"), 0o555)
  chats(join(home, ".hermes"), "from Ace")
  chats(join(home, ".hermes/profiles/reviewer"), "from the reviewer")

  const config = loadConfig("production", { dataDir: home, home })
  const archive = join(home, "download.tar.gz")
  const assistants = [{ slug: "reviewer", name: "Reviewer" }]
  await Bun.write(archive, new Response(await downloadStream(config, assistants, signal)))
  const list = Bun.spawnSync(["tar", "-tzf", archive]).stdout.toString().split("\n")

  expect(list.filter((f) => f && !f.endsWith("/")).sort()).toEqual([
    "agentbox/SOUL.md",
    "agentbox/assistants.json",
    "agentbox/chats.db",
    "agentbox/profiles/reviewer/chats.db",
    "agentbox/profiles/reviewer/memories/MEMORY.md",
    "agentbox/skills/agentbox/agentbox-help/SKILL.md",
    "agentbox/skills/mine/SKILL.md",
    "agentbox/work/app/index.ts",
    "agentbox/work/app/link.ts",
    "agentbox/work/fixed/a.txt",
  ])
  const details = Bun.spawnSync(["tar", "-tvzf", archive]).stdout.toString()
  expect(details).toContain("agentbox/work/app/link.ts -> index.ts")

  // On a new box, with chats and a file of its own.
  const box = await mkdtemp(join(tmpdir(), "restore-"))
  await Bun.write(join(box, "work/notes.md"), "new")
  const help = join(box, ".hermes/skills/agentbox/agentbox-help/SKILL.md")
  await Bun.write(help, "newer")
  chats(join(box, ".hermes"), "from the new box")
  await Bun.write(join(box, ".hermes/state.db-wal"), "old log")
  const steps: string[] = []
  const bringBack = (file: Blob) =>
    restore(loadConfig("production", { dataDir: box, home: box }), file.stream(), signal, {
      addAssistants: async (list) => {
        steps.push(JSON.stringify(list))
        await mkdir(join(box, ".hermes/profiles/reviewer"), { recursive: true })
        return ["Writer"]
      },
      reload: async () => void steps.push("reload"),
    })

  await expect(bringBack(new Blob(["a photo"]))).rejects.toThrow(NotAnArchive)
  expect(steps).toEqual([])
  expect(read(join(box, ".hermes"))).toBe("from the new box")

  expect(await bringBack(Bun.file(archive))).toEqual(["Writer"])
  expect(steps).toEqual([JSON.stringify(assistants), "reload"])
  expect(read(join(box, ".hermes"))).toBe("from Ace")
  expect(read(join(box, ".hermes/profiles/reviewer"))).toBe("from the reviewer")
  expect(await Bun.file(join(box, "work/app/link.ts")).text()).toBe("x")
  expect(await Bun.file(join(box, ".hermes/skills/mine/SKILL.md")).text()).toBe("x")
  expect(await Bun.file(help).text()).toBe("newer")
  expect(await Bun.file(join(box, "work/notes.md")).text()).toBe("new")
  expect((await readdir(box)).filter((name) => name.includes("restore"))).toEqual([])

  for (const dir of [home, box]) {
    await chmod(join(dir, "work/fixed"), 0o755)
    await rm(dir, { recursive: true, force: true })
  }
})

// Root reads everything.
test.skipIf(process.getuid?.() === 0)("a download lists the files it could not read", async () => {
  const home = await mkdtemp(join(tmpdir(), "download-"))
  for (const file of ["open.txt", "secret.txt", "closed/a.txt", "node_modules/b.txt"])
    await Bun.write(join(home, "work", file), "x")
  for (const path of ["secret.txt", "closed", "node_modules/b.txt"])
    await chmod(join(home, "work", path), 0)
  await mkdir(join(home, ".hermes"))
  const archive = join(home, "download.tar.gz")
  const config = loadConfig("production", { dataDir: home, home })
  await Bun.write(archive, new Response(await downloadStream(config, [], signal)))
  const list = Bun.spawnSync([
    "tar",
    "-xzOf",
    archive,
    "agentbox/not-included.txt",
  ]).stdout.toString()
  expect(list.trim().split("\n").sort()).toEqual([
    join(home, "work/closed"),
    join(home, "work/secret.txt"),
  ])
  await chmod(join(home, "work/closed"), 0o755)
  await rm(home, { recursive: true, force: true })
})
