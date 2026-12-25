import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { mkdirSync } from "node:fs"
import { mkdir, mkdtemp, readdir, rm, symlink } from "node:fs/promises"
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
      },
      reload: async () => void steps.push("reload"),
    })

  await expect(bringBack(new Blob(["a photo"]))).rejects.toThrow(NotAnArchive)
  expect(steps).toEqual([])
  expect(read(join(box, ".hermes"))).toBe("from the new box")

  await bringBack(Bun.file(archive))
  expect(steps).toEqual([JSON.stringify(assistants), "reload"])
  expect(read(join(box, ".hermes"))).toBe("from Ace")
  expect(read(join(box, ".hermes/profiles/reviewer"))).toBe("from the reviewer")
  expect(await Bun.file(join(box, "work/app/link.ts")).text()).toBe("x")
  expect(await Bun.file(join(box, ".hermes/skills/mine/SKILL.md")).text()).toBe("x")
  expect(await Bun.file(help).text()).toBe("newer")
  expect(await Bun.file(join(box, "work/notes.md")).text()).toBe("new")
  expect((await readdir(box)).filter((name) => name.includes("restore"))).toEqual([])

  for (const dir of [home, box]) await rm(dir, { recursive: true, force: true })
})
