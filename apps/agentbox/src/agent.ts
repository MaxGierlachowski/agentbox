import { existsSync, readdirSync, readFileSync } from "node:fs"
import { cp, mkdir, rm } from "node:fs/promises"
import { dirname } from "node:path"
import { writeFileAtomic } from "@workspace/infra/fs"
import { childEnv, type ExecOptions, exec, execOk } from "./exec"

/**
 * The uid agents run as (ADR 0018): Hermes, Paseo and its coding agents, Hermes UI and the shared
 * browser. It owns the agent home (HERMES_HOME, PASEO_HOME, repos, CLI and Claude credentials) and
 * cannot read the config server's files (/etc/agentbox, /var/lib/agentbox/{state,secrets}, the CLI token).
 */
export const AGENT_USER = "agentbox-agent"

/**
 * How the config server reaches the agent side. Without a user (development, tests, `agentbox up` as
 * root) commands and files are used directly. With one, every command runs through
 * `sudo -n -u <user>` and every file operation is such a command too: files keep the agent's
 * ownership, and the server needs no access to the agent's home of its own.
 */
let sudoUser: string | null = null
let viaCommands = false

/** `commands` without a user runs the command-based file operations directly (tests). */
export function runAgentsAs(user: string | null, opts: { commands?: boolean } = {}) {
  sudoUser = user
  viaCommands = Boolean(user || opts.commands)
}

/** argv that runs as the agent user. Only the names of `env` go on the command line, never values. */
export function agentArgv(argv: string[], env: ExecOptions["env"] = {}) {
  if (!sudoUser) return argv
  const keep = Object.keys(env).filter((k) => env[k] !== undefined)
  return [
    "sudo",
    "-n",
    "-u",
    sudoUser,
    ...(keep.length ? [`--preserve-env=${keep.join(",")}`] : []),
    "--",
    ...argv,
  ]
}

export const agentExec = (argv: string[], opts: ExecOptions = {}) =>
  exec(agentArgv(argv, opts.env), opts)

export const agentExecOk = (argv: string[], opts: ExecOptions = {}) =>
  execOk(agentArgv(argv, opts.env), opts)

/** Short synchronous command as the agent (reads, listings). */
export function agentRunSync(argv: string[]) {
  const r = Bun.spawnSync(agentArgv(argv), { env: childEnv(), stdout: "pipe", stderr: "ignore" })
  return { ok: r.exitCode === 0, stdout: r.stdout.toString() }
}

/** stdout of a command as the agent, null unless it exits 0. */
const runSync = (argv: string[]) => {
  const r = agentRunSync(argv)
  return r.ok ? r.stdout : null
}

const WRITE = `set -e
mkdir -p -- "$(dirname -- "$1")"
t=$(mktemp -- "$1.tmp.XXXXXX")
trap 'rm -f -- "$t"' EXIT
cat > "$t"
chmod "$2" "$t"
sync -- "$t"
mv -f -- "$t" "$1"`

const UNPACK = 'rm -rf -- "$1" && mkdir -p -- "$1" && tar -C "$1" -xf -'

/** Files in the agent's home, read and written as the agent. */
export const agentFs = {
  read(path: string): string | null {
    if (viaCommands) return runSync(["cat", "--", path])
    try {
      return readFileSync(path, "utf8")
    } catch {
      return null
    }
  },

  exists(path: string) {
    return viaCommands ? runSync(["test", "-e", path]) !== null : existsSync(path)
  },

  /** Names of the subdirectories of `path` ([] if it does not exist). */
  dirs(path: string): string[] {
    if (viaCommands)
      return (runSync(["find", path, "-mindepth", "1", "-maxdepth", "1", "-type", "d"]) ?? "")
        .split("\n")
        .filter(Boolean)
        .map((p) => p.slice(path.replace(/\/$/, "").length + 1))
    if (!existsSync(path)) return []
    return readdirSync(path, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
  },

  /** Atomic write (temp file, fsync, rename); creates the parent directories. */
  async write(path: string, content: string, mode = 0o600) {
    if (viaCommands) {
      await agentExecOk(["sh", "-c", WRITE, "agentbox-write", path, mode.toString(8)], {
        stdin: content,
      })
      return
    }
    await mkdir(dirname(path), { recursive: true })
    await writeFileAtomic(path, content, mode)
  },

  async mkdir(path: string) {
    if (viaCommands) await agentExecOk(["mkdir", "-p", "--", path])
    else await mkdir(path, { recursive: true, mode: 0o700 })
  },

  async rm(path: string) {
    if (viaCommands) await agentExecOk(["rm", "-rf", "--", path])
    else await rm(path, { recursive: true, force: true })
  },

  /** Replaces `dest` with a copy of the directory `src` (`src` only needs to be readable here). */
  async copyDir(src: string, dest: string) {
    if (viaCommands) {
      await execOk([
        "bash",
        "-c",
        'set -o pipefail; s=$1; shift; tar -C "$s" -cf - . | "$@"',
        "agentbox-copy",
        src,
        ...agentArgv(["sh", "-c", UNPACK, "agentbox-unpack", dest]),
      ])
      return
    }
    await rm(dest, { recursive: true, force: true })
    await mkdir(dirname(dest), { recursive: true })
    await cp(src, dest, { recursive: true })
  },
}
