import { existsSync, lstatSync, readFileSync, readlinkSync } from "node:fs"
import { mkdir, rename, rm, symlink } from "node:fs/promises"
import { dirname, join, relative } from "node:path"
import type { CliInstall } from "@workspace/contract"
import { execOk } from "../exec"

export type NpmCli = Extract<CliInstall, { npm: string }>

/** "@infisical/cli@0.46.4" → its name and version. */
export function splitPackage(npm: string) {
  const at = npm.lastIndexOf("@")
  return { name: npm.slice(0, at), version: npm.slice(at + 1) }
}

/**
 * Command line programs from npm, each in a folder of its own and linked into ~/.local/bin, which the
 * assistants and coding agents have last on their path. Nothing here needs root.
 */
export class ProgramFiles {
  constructor(private readonly home: string) {}

  private dir(id: string) {
    return join(this.home, ".local", "share", "agentbox", "programs", id)
  }

  link(bin: string) {
    return join(this.home, ".local", "bin", bin)
  }

  version(id: string, cli: NpmCli): string | null {
    const file = join(this.dir(id), "node_modules", splitPackage(cli.npm).name, "package.json")
    return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).version : null
  }

  async install(id: string, cli: NpmCli, onLine: (line: string) => void, signal?: AbortSignal) {
    const dir = this.dir(id)
    const link = this.link(cli.bin)
    const target = join(dir, "node_modules", ".bin", cli.bin)
    const theirs = lstatSync(link, { throwIfNoEntry: false })
    if (theirs && !this.isOurs(link, dir)) throw new Error(`There is already a ${cli.bin} here.`)
    if (theirs && existsSync(link) && this.version(id, cli) === splitPackage(cli.npm).version)
      return
    // The one in use stays until the new one is complete.
    const fresh = `${dir}.new`
    await rm(fresh, { recursive: true, force: true })
    await mkdir(fresh, { recursive: true })
    try {
      const quiet = ["--no-audit", "--no-fund", "--loglevel=error"]
      await execOk(["npm", "install", "--prefix", fresh, "--save-exact", ...quiet, cli.npm], {
        ...{ cwd: fresh, env: { HOME: this.home }, timeoutMs: 10 * 60_000, onLine, signal },
      })
      if (!existsSync(join(fresh, "node_modules", ".bin", cli.bin)))
        throw new Error(`${cli.npm} brings no command ${cli.bin}`)
      await rm(dir, { recursive: true, force: true })
      await rename(fresh, dir)
    } finally {
      await rm(fresh, { recursive: true, force: true })
    }
    await mkdir(dirname(link), { recursive: true })
    await rm(link, { force: true })
    await symlink(relative(dirname(link), target), link)
  }

  async remove(id: string, cli: NpmCli) {
    const link = this.link(cli.bin)
    if (this.isOurs(link, this.dir(id))) await rm(link, { force: true })
    await rm(this.dir(id), { recursive: true, force: true })
  }

  private isOurs(link: string, dir: string) {
    const stat = lstatSync(link, { throwIfNoEntry: false })
    if (!stat?.isSymbolicLink()) return false
    return join(dirname(link), readlinkSync(link)).startsWith(`${dir}/`)
  }
}
