import { existsSync } from "node:fs"
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises"
import { dirname, join } from "node:path"
import { type Config, paths } from "../config"
import { childEnv, execOk } from "../exec"
import { namedProfiles } from "../hermes/profiles"
import { ASSISTANT, ASSISTANTS_FILE, DATABASES } from "./download"

export class NotAnArchive extends Error {}

/** Copies a file or a folder over what is there; other files in the folder stay. */
async function copyOver(from: string, to: string) {
  if (!existsSync(from)) return
  await mkdir(dirname(to), { recursive: true })
  await execOk(["cp", "-a", "--remove-destination", "-T", from, to])
}

async function unpack(archive: ReadableStream, dir: string, signal: AbortSignal) {
  const tar = Bun.spawn(
    ["tar", "-xz", "-C", dir, "--strip-components=1", "--no-same-owner", "agentbox"],
    { env: childEnv(), stdin: archive, stdout: "ignore", stderr: "ignore", signal },
  )
  if ((await tar.exited) !== 0)
    throw new NotAnArchive("This file is not a complete download from an Agentbox")
}

/**
 * Brings a download (`download.ts`) back, usually on a new box: files and skills with the same name
 * and the chats are replaced, everything else stays. `addAssistants` creates the missing ones and
 * names those that failed, which is also the result; `reload` restarts what still has the old chats open.
 */
export async function restore(
  config: Config,
  archive: ReadableStream,
  signal: AbortSignal,
  steps: { addAssistants: (list: unknown) => Promise<string[]>; reload: () => Promise<void> },
) {
  const { hermesHome, work } = paths(config)
  // In the home folder: moving a database is then one step, and /tmp may be small.
  const dir = await mkdtemp(join(config.home, ".agentbox-restore-"))
  try {
    await unpack(archive, dir, signal)
    const assistants = Bun.file(join(dir, ASSISTANTS_FILE))
    const failed = (await assistants.exists())
      ? await steps.addAssistants(await assistants.json())
      : []
    await copyOver(join(dir, "work"), work)
    const known = namedProfiles(hermesHome).map((slug) => `profiles/${slug}`)
    for (const home of ["", ...known]) {
      const [from, to] = [join(dir, home), join(hermesHome, home)]
      // The box's own skills fit its version; the archive may come from an older box.
      await rm(join(from, "skills/agentbox"), { recursive: true, force: true })
      for (const part of ASSISTANT) await copyOver(join(from, part), join(to, part))
      for (const [file, name] of Object.entries(DATABASES)) {
        if (!existsSync(join(from, name))) continue
        await rename(join(from, name), join(to, file))
        for (const log of ["-wal", "-shm"]) await rm(join(to, file + log), { force: true })
      }
    }
    await steps.reload()
    return failed
  } finally {
    // Folders that were read only at the source came along like that.
    await execOk(["chmod", "-R", "u+rwX", dir])
    await rm(dir, { recursive: true, force: true })
  }
}
