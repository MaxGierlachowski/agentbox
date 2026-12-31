import { createHash } from "node:crypto"
import {
  createReadStream,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
} from "node:fs"
import { chmod, mkdir, readdir, rename, rm, writeFile } from "node:fs/promises"
import { basename, dirname, join, relative } from "node:path"
import type { CliInstall } from "@workspace/contract"
import { CHILD_PATH, execOk } from "../exec"

export type NpmCli = Extract<CliInstall, { npm: string }>
/** Every program the box installs itself, without a host plan. */
export type OwnCli = Exclude<CliInstall, { plan: string }>

/** "@infisical/cli@0.46.4" → its name and version. */
export function splitPackage(npm: string) {
  const at = npm.lastIndexOf("@")
  return { name: npm.slice(0, at), version: npm.slice(at + 1) }
}

/** Where the box's own programs are; one of the owner's never takes a name of these. */
const SYSTEM_DIRS = ["/usr/local/bin", "/usr/local/sbin", "/usr/bin", "/usr/sbin", "/bin", "/sbin"]
const MAX_DOWNLOAD = 500 * 1024 * 1024
const MAX_SCRIPT = 1024 * 1024
const MARK = "# agentbox program"
const ENV_NAME = /^[A-Z_][A-Z0-9_]{0,63}$/

/** What a file is, by its first bytes. */
export function kindOf(head: Uint8Array) {
  const hex = Buffer.from(head.subarray(0, 6)).toString("hex")
  if (hex.startsWith("7f454c46")) return "elf"
  if (hex.startsWith("2321")) return "script"
  if (hex.startsWith("1f8b")) return "tar.gz"
  if (hex.startsWith("fd377a585a00")) return "tar.xz"
  if (hex.startsWith("425a68")) return "tar.bz2"
  if (hex.startsWith("504b0304")) return "zip"
  return null
}

/** The machine an ELF program is for, or null when it runs here. */
export function elfMismatch(head: Uint8Array, arch = process.arch) {
  if (head.length < 20) return null
  const machine = (head[18] ?? 0) | ((head[19] ?? 0) << 8)
  const wanted = arch === "arm64" ? 0xb7 : arch === "x64" ? 0x3e : machine
  return machine === wanted ? null : "This program is for another kind of computer."
}

/** Downloads to `file` (when given) and returns the checksum. Never more than `max` bytes. */
export async function download(
  url: string,
  file: string | null,
  max: number,
  signal?: AbortSignal,
) {
  const res = await fetch(url, {
    signal: signal ?? AbortSignal.timeout(10 * 60_000),
    redirect: "follow",
  })
  if (!res.ok || !res.body)
    throw new Error(`${new URL(url).host} answers ${res.status} for this address.`)
  const hash = createHash("sha256")
  const writer = file ? Bun.file(file).writer() : null
  let size = 0
  let head = new Uint8Array(0)
  try {
    for await (const chunk of res.body) {
      size += chunk.length
      if (size > max) throw new Error("This file is too big.")
      if (head.length < 64) head = new Uint8Array([...head, ...chunk.subarray(0, 64 - head.length)])
      hash.update(chunk)
      writer?.write(chunk)
    }
  } finally {
    await writer?.end()
  }
  return { sha256: hash.digest("hex"), head, size }
}

export async function sha256Of(file: string) {
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest("hex")
}

/** Single quotes for a POSIX shell. */
const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`

/** Files called `name` below `dir` that can be started, nearest first. Follows no link out of `dir`. */
function findProgram(dir: string, name: string) {
  const root = realpathSync(dir)
  const found: string[] = []
  const walk = (at: string, depth: number) => {
    if (depth > 8) return
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name)
      if (entry.isDirectory()) walk(path, depth + 1)
      else if (entry.name === name) {
        const real = existsSync(path) ? realpathSync(path) : ""
        if (real.startsWith(`${root}/`) && lstatSync(real).isFile()) found.push(path)
      }
    }
  }
  walk(dir, 0)
  const rank = (p: string) => (/\/bin\//.test(p) ? 0 : 1) * 100 + p.split("/").length
  return found.sort((a, b) => rank(a) - rank(b))
}

interface Meta {
  /** The installed source, as confirmed. */
  source: string
  /** The folder of this install, below the program's folder. */
  current: string
  /** The program, relative to the program's folder. */
  target: string
  version: string | null
  /** Of the program as installed. */
  sha256: string
}

/**
 * Command line programs, each in a folder of its own in ~/.local/share/agentbox/programs and started through a
 * small script in ~/.local/bin, which the assistants and coding agents have last on their path. The script sets
 * the program's environment (nothing secret) and starts it. Nothing here needs root, and nothing is ever written
 * over a program that is not ours.
 */
export class ProgramFiles {
  constructor(
    private readonly home: string,
    private readonly systemDirs = SYSTEM_DIRS,
  ) {}

  private dir(id: string) {
    return join(this.home, ".local", "share", "agentbox", "programs", id)
  }

  link(bin: string) {
    return join(this.home, ".local", "bin", bin)
  }

  private meta(id: string): Meta | null {
    const file = join(this.dir(id), "agentbox.json")
    return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Meta) : null
  }

  private target(id: string, cli: OwnCli) {
    if ("npm" in cli) return join(this.dir(id), "node_modules", ".bin", cli.bin)
    const meta = this.meta(id)
    return meta ? join(this.dir(id), meta.target) : null
  }

  version(id: string, cli: OwnCli): string | null {
    if (!("npm" in cli)) return this.meta(id)?.version ?? null
    const file = join(this.dir(id), "node_modules", splitPackage(cli.npm).name, "package.json")
    return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).version : null
  }

  /** Whether exactly this source is installed. */
  private isCurrent(id: string, cli: OwnCli) {
    if ("npm" in cli) return this.version(id, cli) === splitPackage(cli.npm).version
    const target = this.target(id, cli)
    return this.meta(id)?.source === JSON.stringify(cli) && !!target && existsSync(target)
  }

  async install(
    id: string,
    cli: OwnCli,
    onLine: (line: string) => void,
    signal?: AbortSignal,
    env: Record<string, string> = {},
  ) {
    const dir = this.dir(id)
    const link = this.link(cli.bin)
    const system = this.systemDirs.find((d) => existsSync(join(d, cli.bin)))
    if (system) throw new Error(`The box has a program called ${cli.bin} already (${system}).`)
    const theirs = lstatSync(link, { throwIfNoEntry: false })
    if (theirs && !this.isOurs(link, dir)) throw new Error(`There is already a ${cli.bin} here.`)
    if (!(theirs && existsSync(link) && this.isCurrent(id, cli))) {
      if ("npm" in cli) await this.installNpm(dir, cli, onLine, signal)
      else await this.installInto(id, cli, onLine, signal)
    }
    await this.relink(id, cli, env)
  }

  private async installNpm(
    dir: string,
    cli: NpmCli,
    onLine: (l: string) => void,
    signal?: AbortSignal,
  ) {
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
  }

  /**
   * Into a new folder of its own, which never moves: programs installed by uv or a script know their path. The
   * one in use stays until the new one is complete.
   */
  private async installInto(
    id: string,
    cli: Exclude<OwnCli, NpmCli>,
    onLine: (line: string) => void,
    signal?: AbortSignal,
  ) {
    const dir = this.dir(id)
    const current = `i-${Date.now()}`
    const at = join(dir, current)
    await mkdir(at, { recursive: true })
    try {
      const { target, version } =
        "pypi" in cli
          ? await this.fromPypi(at, cli, onLine, signal)
          : "url" in cli
            ? await this.fromUrl(at, cli, onLine, signal)
            : await this.fromScript(at, cli, onLine, signal)
      await chmod(target, 0o755)
      const meta: Meta = {
        ...{ source: JSON.stringify(cli), current, version },
        ...{ target: relative(dir, target), sha256: await sha256Of(realpathSync(target)) },
      }
      await writeFile(join(dir, "agentbox.json"), JSON.stringify(meta, null, 2))
      onLine(`${cli.bin}: sha256 ${meta.sha256}`)
    } catch (err) {
      await rm(at, { recursive: true, force: true })
      throw err
    }
    for (const old of await readdir(dir))
      if (old.startsWith("i-") && old !== current)
        await rm(join(dir, old), { recursive: true, force: true })
  }

  private async fromPypi(
    at: string,
    cli: Extract<OwnCli, { pypi: string }>,
    onLine: (line: string) => void,
    signal?: AbortSignal,
  ) {
    const uv = this.systemDirs.map((d) => join(d, "uv")).find((p) => existsSync(p))
    if (!uv) throw new Error("Python programs need uv on the box. Add uv first.")
    await execOk([uv, "tool", "install", "--no-config", cli.pypi], {
      cwd: at,
      env: {
        ...{ HOME: this.home, UV_TOOL_DIR: join(at, "tools"), UV_TOOL_BIN_DIR: join(at, "bin") },
        UV_PYTHON_INSTALL_DIR: join(at, "python"),
      },
      ...{ timeoutMs: 10 * 60_000, onLine, signal },
    })
    const target = join(at, "bin", cli.bin)
    if (!existsSync(target)) {
      const has = existsSync(join(at, "bin")) ? readdirSync(join(at, "bin")).join(", ") : "none"
      throw new Error(`${cli.pypi} brings no command ${cli.bin}. It brings: ${has}.`)
    }
    return { target, version: cli.pypi.split("==")[1] ?? null }
  }

  private async fromUrl(
    at: string,
    cli: Extract<OwnCli, { url: string }>,
    onLine: (line: string) => void,
    signal?: AbortSignal,
  ) {
    onLine(`Downloading ${cli.url}`)
    const file = join(at, "download")
    const { sha256, head } = await download(cli.url, file, MAX_DOWNLOAD, signal)
    if (sha256 !== cli.sha256)
      throw new Error("The file at this address changed since it was confirmed. Look it up again.")
    const kind = kindOf(head)
    if (kind === "elf" || kind === "script") {
      const mismatch = kind === "elf" ? elfMismatch(head) : null
      if (mismatch) throw new Error(mismatch)
      await mkdir(join(at, "bin"))
      await rename(file, join(at, "bin", cli.bin))
      return { target: join(at, "bin", cli.bin), version: null }
    }
    if (!kind) throw new Error("This file is neither a program nor an archive.")
    const files = join(at, "files")
    await mkdir(files)
    const unpack =
      kind === "zip"
        ? ["unzip", "-q", file, "-d", files]
        : ["tar", "--no-same-owner", "-xf", file, "-C", files]
    await execOk(unpack, { cwd: at, timeoutMs: 5 * 60_000, signal })
    await rm(file)
    if (cli.path) {
      const target = join(files, cli.path)
      if (!existsSync(target) || !realpathSync(target).startsWith(`${realpathSync(files)}/`))
        throw new Error(`The archive has no ${cli.path}.`)
      return { target, version: null }
    }
    const [target] = findProgram(files, cli.bin)
    if (!target) throw new Error(`The archive has no program called ${cli.bin}.`)
    return { target, version: null }
  }

  /**
   * The vendor's script runs as the box's user with a home of its own (so it installs there and changes no
   * settings of the real one), stdin closed and no `sudo`. It is the very script the owner confirmed.
   */
  private async fromScript(
    at: string,
    cli: Extract<OwnCli, { script: string }>,
    onLine: (line: string) => void,
    signal?: AbortSignal,
  ) {
    onLine(`Downloading ${cli.script}`)
    const script = join(at, "install.sh")
    const { sha256 } = await download(cli.script, script, MAX_SCRIPT, signal)
    if (sha256 !== cli.sha256)
      throw new Error("The install script changed since it was confirmed. Look it up again.")
    const home = join(at, "home")
    const noRoot = join(at, "no-root")
    await Promise.all([home, noRoot, join(at, "tmp")].map((d) => mkdir(d, { recursive: true })))
    for (const name of ["sudo", "doas", "su", "pkexec"])
      await writeFile(
        join(noRoot, name),
        "#!/bin/sh\necho 'agentbox: no root here' >&2\nexit 1\n",
        {
          mode: 0o755,
        },
      )
    onLine("Running the install script (not pinned: it fetches what it wants).")
    await execOk([`/bin/${cli.shell}`, script], {
      cwd: home,
      env: {
        ...{
          HOME: home,
          PATH: `${noRoot}:${CHILD_PATH}`,
          TMPDIR: join(at, "tmp"),
          SHELL: "/bin/bash",
        },
        ...{ XDG_CONFIG_HOME: undefined, XDG_DATA_HOME: undefined, XDG_CACHE_HOME: undefined },
        ...{ XDG_STATE_HOME: undefined, XDG_BIN_HOME: undefined, CI: "1", NONINTERACTIVE: "1" },
      },
      ...{ timeoutMs: 10 * 60_000, onLine, signal },
    })
    const [target] = findProgram(home, cli.bin)
    if (!target) throw new Error(`The script installed no program called ${cli.bin}.`)
    const version = await execOk([target, "--version"], {
      ...{ cwd: home, env: { HOME: home }, timeoutMs: 15_000 },
    })
      .then((r) => r.stdout.match(/\d+\.\d+(\.\d+)?[\w.+-]*/)?.[0] ?? null)
      .catch(() => null)
    return { target, version }
  }

  /** Writes the command in ~/.local/bin: the program's environment, then the program. */
  async relink(id: string, cli: OwnCli, env: Record<string, string>) {
    const target = this.target(id, cli)
    if (!target || !existsSync(target)) throw new Error(`${cli.bin} is not installed.`)
    const link = this.link(cli.bin)
    if (lstatSync(link, { throwIfNoEntry: false }) && !this.isOurs(link, this.dir(id)))
      throw new Error(`There is already a ${cli.bin} here.`)
    const lines = ["#!/bin/sh", `${MARK} ${id}: written by agentbox, removed with the program.`]
    for (const [name, value] of Object.entries(env)) {
      if (!ENV_NAME.test(name) || /[\0\n\r]/.test(value)) throw new Error(`${name} cannot be set.`)
      lines.push(`export ${name}=${quote(value)}`)
    }
    lines.push(`exec ${quote(target)} "$@"`, "")
    await mkdir(dirname(link), { recursive: true })
    const fresh = `${link}.agentbox-new`
    await writeFile(fresh, lines.join("\n"), { mode: 0o755 })
    await rename(fresh, link)
  }

  async remove(id: string, cli: OwnCli) {
    const link = this.link(cli.bin)
    if (this.isOurs(link, this.dir(id))) await rm(link, { force: true })
    await rm(this.dir(id), { recursive: true, force: true })
  }

  /** A link into its folder (before 0.38) or the command this class writes for it. */
  private isOurs(link: string, dir: string) {
    const stat = lstatSync(link, { throwIfNoEntry: false })
    if (stat?.isSymbolicLink()) return join(dirname(link), readlinkSync(link)).startsWith(`${dir}/`)
    if (!stat?.isFile() || stat.size > 64_000) return false
    const text = readFileSync(link, "utf8")
    return text.includes(`${MARK} ${basename(dir)}:`) && text.includes(`'${dir}/`)
  }
}
