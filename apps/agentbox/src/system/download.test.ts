import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { mkdtemp, rm, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { loadConfig } from "../config"
import { downloadStream } from "./download"

test("the download holds work, assistants and chats, and no keys", async () => {
  const home = await mkdtemp(join(tmpdir(), "download-"))
  const files = [
    "work/app/index.ts",
    "work/app/node_modules/x/index.js",
    ".hermes/SOUL.md",
    ".hermes/.env",
    ".hermes/auth.json",
    ".hermes/skills/mine/SKILL.md",
    ".hermes/profiles/reviewer/memories/MEMORY.md",
  ]
  for (const file of files) await Bun.write(join(home, file), "x")
  await symlink("index.ts", join(home, "work/app/link.ts"))
  const db = new Database(join(home, ".hermes/state.db"))
  db.run("CREATE TABLE messages (content TEXT)")
  db.close()

  const config = loadConfig("production", { dataDir: home, home })
  const archive = join(home, "download.tar.gz")
  await Bun.write(archive, new Response(await downloadStream(config, new AbortController().signal)))
  const list = Bun.spawnSync(["tar", "-tzf", archive]).stdout.toString().split("\n")

  expect(list.filter((f) => f && !f.endsWith("/")).sort()).toEqual([
    "agentbox/SOUL.md",
    "agentbox/chats.db",
    "agentbox/profiles/reviewer/memories/MEMORY.md",
    "agentbox/skills/mine/SKILL.md",
    "agentbox/work/app/index.ts",
    "agentbox/work/app/link.ts",
  ])
  const details = Bun.spawnSync(["tar", "-tvzf", archive]).stdout.toString()
  expect(details).toContain("agentbox/work/app/link.ts -> index.ts")
  await rm(home, { recursive: true, force: true })
})
