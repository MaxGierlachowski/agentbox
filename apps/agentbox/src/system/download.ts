import { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import { mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Config } from "../config"
import { paths } from "../config"
import { childEnv } from "../exec"

/** What an assistant is made of: instructions, memory, skills and routines. No keys, no logins. */
const ASSISTANT = ["SOUL.md", "memories", "skills", "cron/jobs.json"]
/** Can be installed again. */
const LEFT_OUT = ["node_modules", ".venv", ".next", "__pycache__"]

/**
 * The owner's work as a .tar.gz stream: ~/work, what makes Ace and the extra assistants, and all chats
 * (Hermes' SQLite database). Connected accounts and keys are not part of it.
 */
export async function downloadStream(config: Config, signal: AbortSignal) {
  const { hermesHome, work } = paths(config)
  const dir = await mkdtemp(join(tmpdir(), "agentbox-download-"))
  const chats = join(hermesHome, "state.db")
  if (existsSync(chats)) {
    // A copy, because Ace keeps writing to the original.
    const db = new Database(chats, { readonly: true })
    db.run("VACUUM INTO ?", [join(dir, "chats.db")])
    db.close()
  }
  const profiles = await readdir(join(hermesHome, "profiles")).catch(() => [])
  const homes = ["", ...profiles.map((slug) => `profiles/${slug}/`)]
  const assistants = homes
    .flatMap((home) => ASSISTANT.map((part) => home + part))
    .filter((path) => existsSync(join(hermesHome, path)))
  const tar = Bun.spawn(
    [
      "tar",
      "-cz",
      ...LEFT_OUT.map((name) => `--exclude=${name}`),
      // S: links keep pointing where they did.
      "--transform=s,^,agentbox/,S",
      ...["-C", dir, ...(await readdir(dir))],
      ...["-C", hermesHome, ...assistants],
      ...(existsSync(work) ? ["-C", join(work, ".."), "work"] : []),
    ],
    { env: childEnv(), stderr: "ignore", signal },
  )
  void tar.exited.then(() => rm(dir, { recursive: true, force: true }))
  return tar.stdout
}
