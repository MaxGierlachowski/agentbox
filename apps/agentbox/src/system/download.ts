import { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Config } from "../config"
import { paths } from "../config"
import { childEnv } from "../exec"
import { namedProfiles } from "../hermes/profiles"

/** What an assistant is made of: instructions, memory, skills and routines. No keys, no logins. */
export const ASSISTANT = ["SOUL.md", "memories", "skills", "cron/jobs.json"]
/** The databases of an assistant and their names in the archive. */
export const DATABASES = {
  "state.db": "chats.db",
  "projects.db": "projects.db",
  "kanban.db": "kanban.db",
}
/** Names and roles of the extra assistants. */
export const ASSISTANTS_FILE = "assistants.json"
/** Lists what this service may not read, for example files a container wrote as root. */
const NOT_INCLUDED = "not-included.txt"
/** Can be installed again. */
const LEFT_OUT = ["node_modules", ".venv", ".next", "__pycache__"]

async function unreadable(paths: string[]) {
  const leftOut = LEFT_OUT.flatMap((name) => ["-o", "-name", name]).slice(1)
  const denied = ["(", "!", "-readable", "-o", "-type", "d", "!", "-executable", ")"]
  const find = Bun.spawn(
    [
      "find",
      ...paths,
      "(",
      ...leftOut,
      ")",
      "-prune",
      "-o",
      "!",
      "-type",
      "l",
      ...denied,
      "-print",
    ],
    { env: childEnv(), stderr: "ignore" },
  )
  return new Response(find.stdout).text()
}

/** A copy, because Ace keeps writing to the original. */
function copyDatabase(from: string, to: string) {
  const db = new Database(from, { readonly: true })
  db.run("VACUUM INTO ?", [to])
  db.close()
}

/**
 * The owner's work as a .tar.gz stream: ~/work, what makes Ace and the extra assistants, and all
 * their chats. Connected accounts and keys are not part of it. `restore.ts` reads it again.
 */
export async function downloadStream(config: Config, assistants: unknown, signal: AbortSignal) {
  const { hermesHome, work } = paths(config)
  const dir = await mkdtemp(join(tmpdir(), "agentbox-download-"))
  await Bun.write(join(dir, ASSISTANTS_FILE), JSON.stringify(assistants))
  const homes = ["", ...namedProfiles(hermesHome).map((slug) => `profiles/${slug}/`)]
  for (const home of homes) {
    await mkdir(join(dir, home), { recursive: true })
    for (const [file, name] of Object.entries(DATABASES)) {
      const from = join(hermesHome, home, file)
      if (existsSync(from)) copyDatabase(from, join(dir, home, name))
    }
  }
  const parts = homes
    .flatMap((home) => ASSISTANT.map((part) => home + part))
    .filter((path) => existsSync(join(hermesHome, path)))
  const missing = await unreadable([
    ...parts.map((path) => join(hermesHome, path)),
    ...(existsSync(work) ? [work] : []),
  ])
  if (missing) await Bun.write(join(dir, NOT_INCLUDED), missing)
  const tar = Bun.spawn(
    [
      "tar",
      "-cz",
      ...LEFT_OUT.map((name) => `--exclude=${name}`),
      // S: links keep pointing where they did.
      "--transform=s,^,agentbox/,S",
      ...["-C", dir, ...(await readdir(dir))],
      ...["-C", hermesHome, ...parts],
      ...(existsSync(work) ? ["-C", join(work, ".."), "work"] : []),
    ],
    { env: childEnv(), stderr: "ignore", signal },
  )
  void tar.exited.then(() => rm(dir, { recursive: true, force: true }))
  return tar.stdout
}
