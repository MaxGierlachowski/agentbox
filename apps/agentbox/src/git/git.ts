import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { mkdir, rename, rm, writeFile } from "node:fs/promises"
import { hostname } from "node:os"
import { join } from "node:path"
import type {
  RemoteRepo,
  RepoRemoval,
  SharedProject,
  SshCheck,
  SshReplacement,
  SshStatus,
} from "@workspace/contract"
import { exec, execOk } from "../exec"
import type { Kv } from "../kv"
import { log } from "../log"
import type { WorkingAgent } from "../paseo/agents"
import type { RunService, StepLog } from "../runs/service"
import { isOurLink } from "../skills/repo-links"
import type { CliService } from "./clis"

type GitHost = "github.com" | "gitlab.com"
type Registered = SshStatus["registered"]
type KeyHost = keyof Registered

/** `git@github.com:owner/repo.git` or `https://host/owner/repo(.git)` → host + owner/repo. */
export function parseRepoUrl(url: string) {
  const m =
    url.match(/^git@([^:]+):(.+?)(?:\.git)?$/) ??
    url.match(/^(?:ssh|https?):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+?)(?:\.git)?\/?$/)
  if (!m) return null
  const [, host, fullName] = m as unknown as [string, string, string]
  if (
    !/^[\w.-]+(\/[\w.-]+)+$/.test(fullName) ||
    fullName.split("/").some((p) => p === ".." || p === ".")
  )
    return null
  return { host, fullName }
}

const HOST_CLI = { "github.com": "gh", "gitlab.com": "glab" } as const

/** `https://token@host/…`: git would show the token in its process arguments. */
export const hasLogin = (url: string) => /^\s*https?:\/\/[^/?#]*@/i.test(url)

/** Where to clone from: HTTPS with the CLI's login when there is one, otherwise the URL as given. */
export function cloneUrl(
  url: string,
  target: { host: string; fullName: string },
  authed: string[],
) {
  if (authed.includes(target.host)) return `https://${target.host}/${target.fullName}.git`
  // Bitbucket knows the box by its SSH key only, whatever address was copied.
  return target.host === "bitbucket.org" ? `git@${target.host}:${target.fullName}.git` : url
}

/** Enough to fill the line of a small box without being throttled by the host. */
const CLONES_AT_ONCE = 4

/** The project a new repository goes into, when it is not one of its own. */
type SharedPlace = { name: string; main: boolean }

export class GitService {
  /** Ends when the last repository so far is announced. */
  private announced: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly deps: {
      home: string
      work: string
      runs: RunService
      clis: CliService
      kv: Kv
      /** A repository arrived on the box. */
      onCloned?: (name: string, dir: string, shared?: SharedPlace) => Promise<unknown>
      /** Coding agents that work right now. */
      agents: () => Promise<WorkingAgent[]>
      /** A repository was deleted from the box. */
      onRemoved?: (dir: string) => Promise<unknown>
    },
  ) {}

  private env() {
    return { HOME: this.deps.home }
  }

  private get sshDir() {
    return join(this.deps.home, ".ssh")
  }

  private get keyPath() {
    return join(this.sshDir, "id_ed25519")
  }

  async identity() {
    const name = (
      await exec(["git", "config", "--global", "user.name"], { env: this.env() })
    ).stdout.trim()
    const email = (
      await exec(["git", "config", "--global", "user.email"], { env: this.env() })
    ).stdout.trim()
    return name && email ? { name, email } : null
  }

  async setIdentity(id: { name: string; email: string }) {
    await execOk(["git", "config", "--global", "user.name", id.name], { env: this.env() })
    await execOk(["git", "config", "--global", "user.email", id.email], { env: this.env() })
    await execOk(["git", "config", "--global", "init.defaultBranch", "main"], { env: this.env() })
    return id
  }

  /** After a GitHub sign-in: commits get the owner's name unless one is set already. */
  async adoptGithubIdentity() {
    if (await this.identity()) return
    const identity = await this.deps.clis.githubIdentity()
    if (identity) await this.setIdentity(identity)
  }

  async sshStatus(): Promise<SshStatus> {
    const pubPath = `${this.keyPath}.pub`
    const publicKey = existsSync(pubPath) ? readFileSync(pubPath, "utf8").trim() : null
    let fingerprint: string | null = null
    if (publicKey) {
      const r = await exec(["ssh-keygen", "-lf", pubPath])
      fingerprint = r.stdout.split(" ")[1] ?? null
    }
    const registered: Registered = {
      "github.com": false,
      "gitlab.com": false,
      "bitbucket.org": false,
      ...this.deps.kv.get<Partial<Registered>>("ssh.registered"),
    }
    return { publicKey, fingerprint, registered }
  }

  async sshGenerate() {
    await mkdir(this.sshDir, { recursive: true, mode: 0o700 })
    if (!existsSync(this.keyPath)) await this.makeKey(this.keyPath)
    // First connection to a new host must not prompt (agents run unattended).
    const config = join(this.sshDir, "config")
    if (!existsSync(config))
      await writeFile(
        config,
        "Host *\n  StrictHostKeyChecking accept-new\n  IdentityFile ~/.ssh/id_ed25519\n",
        {
          mode: 0o600,
        },
      )
    return this.sshStatus()
  }

  private makeKey(path: string) {
    const comment = `agentbox@${hostname()}`
    return execOk(["ssh-keygen", "-t", "ed25519", "-N", "", "-C", comment, "-f", path])
  }

  async sshRegister(host: GitHost) {
    const status = await this.sshStatus()
    if (!status.publicKey) throw new Error("Generate a key first")
    await this.addKey(host, `${this.keyPath}.pub`)
    this.deps.kv.set("ssh.registered", { ...status.registered, [host]: true })
    return this.sshStatus()
  }

  /** `confirm` is the fingerprint of the key that goes, so a second tap cannot replace the new one. */
  async sshReplace(confirm?: string): Promise<SshReplacement> {
    const old = await this.sshStatus()
    if (!old.publicKey || !old.fingerprint) throw new Error("Generate a key first")
    const known = (Object.keys(old.registered) as KeyHost[]).filter((h) => old.registered[h])
    const automatic: GitHost[] = []
    for (const host of ["github.com", "gitlab.com"] as const)
      if (known.includes(host) && (await this.deps.clis.user(HOST_CLI[host]))) automatic.push(host)
    const manual = known.filter((h) => !automatic.some((a) => a === h))
    if (confirm !== old.fingerprint)
      return {
        done: false,
        confirm: old.fingerprint,
        automatic,
        manual,
        leftover: manual,
        ssh: old,
      }

    const next = `${this.keyPath}.new`
    await rm(next, { force: true })
    await rm(`${next}.pub`, { force: true })
    await this.makeKey(next)
    await rename(next, this.keyPath)
    await rename(`${next}.pub`, `${this.keyPath}.pub`)

    const added: GitHost[] = []
    const leftover: KeyHost[] = [...manual]
    for (const host of automatic) {
      if (
        await this.addKey(host, `${this.keyPath}.pub`).then(
          () => true,
          () => false,
        )
      )
        added.push(host)
      if (!(await this.deleteKey(host, old.publicKey).catch(() => false))) leftover.push(host)
    }
    this.deps.kv.set("ssh.registered", Object.fromEntries(added.map((h) => [h, true])))
    return {
      done: true,
      confirm: null,
      automatic: added,
      manual: known.filter((h) => !added.some((a) => a === h)),
      leftover,
      ssh: await this.sshStatus(),
    }
  }

  private async addKey(host: GitHost, pub: string) {
    const title = `agentbox ${hostname()}`
    const argv =
      host === "github.com"
        ? ["gh", "ssh-key", "add", pub, "--title", title, "--type", "authentication"]
        : ["glab", "ssh-key", "add", pub, "--title", title]
    const r = await exec(argv, { env: this.env(), timeoutMs: 30_000 })
    if (host === "github.com" && /admin:public_key/.test(r.stdout + r.stderr))
      throw new Error("Add the key yourself at https://github.com/settings/ssh/new")
    // "already exists" counts as registered.
    if (r.code !== 0 && !/already|exists|taken/i.test(r.stdout + r.stderr))
      throw new Error(`Could not add the key: ${(r.stderr || r.stdout).trim().slice(0, 300)}`)
  }

  /** Signs out and takes the box's key off the account. Returns what the owner still has to do. */
  async signOut(cli: "gh" | "glab", host?: string) {
    const known = cli === "gh" ? "github.com" : "gitlab.com"
    const removed = host && host !== known ? true : await this.sshUnregister(known)
    await this.deps.clis.signOut(cli, host)
    return removed
      ? null
      : `The key of this box is still in your ${known} account. Remove it there.`
  }

  /** False when the key had to stay. */
  private async sshUnregister(host: GitHost) {
    const { publicKey, registered } = await this.sshStatus()
    if (!publicKey || !registered[host]) return true
    if (!(await this.deleteKey(host, publicKey))) return false
    this.deps.kv.set("ssh.registered", { ...registered, [host]: false })
    return true
  }

  private async deleteKey(host: GitHost, publicKey: string) {
    const api = (args: string[]) =>
      exec([HOST_CLI[host], "api", ...args], { env: this.env(), timeoutMs: 20_000 })
    const list = await api(["user/keys?per_page=100"])
    if (list.code !== 0) return false
    // Hosts keep the key without its comment.
    const own = publicKey.split(" ").slice(0, 2).join(" ")
    const keys = JSON.parse(list.stdout) as { id: number; key: string }[]
    const id = keys.find((k) => k.key.startsWith(own))?.id
    return !id || (await api(["--method", "DELETE", `user/keys/${id}`])).code === 0
  }

  /** Bitbucket has no CLI here: its SSH server says whether it knows the key. */
  async sshCheck(host: "bitbucket.org"): Promise<SshCheck> {
    const { registered } = await this.sshGenerate()
    const r = await exec(["ssh", "-T", "-o", "BatchMode=yes", `git@${host}`], {
      env: this.env(),
      timeoutMs: 20_000,
    })
    const accepted = r.code === 0
    const reachable = accepted || r.stderr.includes("Permission denied")
    if (reachable) this.deps.kv.set("ssh.registered", { ...registered, [host]: accepted })
    return { ...(await this.sshStatus()), reachable }
  }

  private cloned(host: string, fullName: string) {
    return existsSync(join(this.deps.work, host, fullName, ".git"))
  }

  async listRemote(host: GitHost): Promise<RemoteRepo[]> {
    if (host === "github.com") {
      const r = await execOk(
        [
          "gh",
          "api",
          "--paginate",
          "user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member",
        ],
        { env: this.env(), timeoutMs: 60_000 },
      )
      // --paginate concatenates JSON arrays: "][" between pages.
      const repos = JSON.parse(
        `[${r.stdout
          .trim()
          .replace(/\]\s*\[/g, ",")
          .replace(/^\[|\]$/g, "")}]`,
      ) as {
        full_name: string
        ssh_url: string
        description: string | null
        pushed_at: string | null
        private: boolean
      }[]
      return repos.slice(0, 300).map((x) => ({
        host,
        fullName: x.full_name,
        sshUrl: x.ssh_url,
        description: x.description,
        pushedAt: x.pushed_at,
        private: x.private,
        cloned: this.cloned(host, x.full_name),
      }))
    }
    const r = await execOk(
      ["glab", "api", "projects?membership=true&order_by=last_activity_at&per_page=100"],
      { env: this.env(), timeoutMs: 60_000 },
    )
    const repos = JSON.parse(r.stdout) as {
      path_with_namespace: string
      ssh_url_to_repo: string
      description: string | null
      last_activity_at: string | null
      visibility: string
    }[]
    return repos.map((x) => ({
      host,
      fullName: x.path_with_namespace,
      sshUrl: x.ssh_url_to_repo,
      description: x.description,
      pushedAt: x.last_activity_at,
      private: x.visibility !== "public",
      cloned: this.cloned(host, x.path_with_namespace),
    }))
  }

  /** Repositories that are being copied to the box right now. */
  readonly arriving = new Map<string, { path: string; fullName: string }>()

  listLocal() {
    const out: { path: string; fullName: string; host: string }[] = []
    if (!existsSync(this.deps.work)) return out
    const walk = (dir: string, depth: number) => {
      if (existsSync(join(dir, ".git"))) {
        const rel = dir.slice(this.deps.work.length + 1).split("/")
        out.push({ path: dir, host: rel[0] ?? "", fullName: rel.slice(1).join("/") })
        return
      }
      if (depth > 4) return
      for (const e of readdirSync(dir, { withFileTypes: true }))
        if (e.isDirectory() && !e.name.startsWith(".")) walk(join(dir, e.name), depth + 1)
    }
    walk(this.deps.work, 0)
    return out
  }

  /** `confirm` stands for exactly what the owner was warned about: newer work asks again. */
  async remove(path: string, confirm?: string): Promise<RepoRemoval> {
    if (!this.listLocal().some((r) => r.path === path)) throw new Error("No such project here.")
    if (!statSync(join(path, ".git")).isDirectory())
      throw new Error("This is a working copy of another project. Remove that one.")
    const { state, ...lost } = await this.onlyHere(path)
    if (confirm !== state) return { done: false, confirm: state, ...lost }
    for (const tree of lost.worktrees)
      await execOk(["git", "-C", path, "worktree", "remove", "--force", tree], { env: this.env() })
    await rm(path, { recursive: true, force: true })
    await this.deps.onRemoved?.(path)
    return { done: true, confirm: null, ...lost }
  }

  /** What no other place has. Any git error throws, so nothing is deleted unseen. */
  private async onlyHere(dir: string) {
    const git = async (cwd: string, ...args: string[]) =>
      (await execOk(["git", "-C", cwd, ...args], { env: this.env() })).stdout
    const worktrees = (await git(dir, "worktree", "list", "--porcelain", "-z"))
      .split("\0")
      .flatMap((l) => (l.startsWith("worktree ") ? [l.slice("worktree ".length)] : []))
      .slice(1)
      .filter((tree) => existsSync(tree))
    const entries: string[] = []
    for (const cwd of [dir, ...worktrees]) {
      const args = ["--porcelain", "-z", "--no-renames", "--untracked-files=all"]
      const out = await git(cwd, "status", ...args, "--ignored=matching")
      const isLoss = (e: string) => !isOurLink(this.deps.home, join(cwd, e.slice(3)))
      entries.push(...out.split("\0").filter((e) => e && isLoss(e)))
    }
    const ignored = entries.filter((e) => e.startsWith("!! ")).map((e) => e.slice(3))
    const stashes = await git(dir, "stash", "list")
    const agents = await this.agentsIn([dir, ...worktrees])
    const refs = ["--exclude=refs/stash", "--all", "--not", "--remotes"]
    const commits = (await git(dir, "rev-list", ...refs)).split("\n").filter(Boolean)
    return {
      state: createHash("sha256")
        .update(JSON.stringify([dir, worktrees, entries, stashes, commits, agents]))
        .digest("hex"),
      changedFiles: entries.length - ignored.length,
      unpushedCommits: commits.length,
      stashes: stashes.split("\n").filter(Boolean).length,
      ignored: ignored
        .sort((a, b) => Number(a.endsWith("/")) - Number(b.endsWith("/")))
        .slice(0, 20),
      worktrees,
      agents: agents?.map((a) => a.name) ?? null,
    }
  }

  private async agentsIn(dirs: string[]) {
    try {
      return (await this.deps.agents()).filter(({ cwd }) =>
        dirs.some((dir) => `${cwd}/`.startsWith(`${dir}/`)),
      )
    } catch (err) {
      log.warn({ err: (err as Error).message.slice(0, 200) }, "could not list the agents")
      return null
    }
  }

  clone(urls: string[], actor: string, projects: SharedProject[] = []) {
    if (urls.some(hasLogin))
      throw new Error("Sign in to GitHub or GitLab instead of putting a token into the address.")
    // By folder: two clones into the same one would break each other.
    const byDir = new Map(
      urls.map((url) => {
        const target = parseRepoUrl(url)
        if (!target) throw new Error(`Not a repository URL: ${url}`)
        return [`${target.host}/${target.fullName}`, { url, target }]
      }),
    )
    const repos = [...byDir.values()]
    const shared = new Map<string, SharedPlace>(
      projects.flatMap(({ name, repos }) =>
        repos.map((url, i) => [url, { name, main: i === 0 }] as const),
      ),
    )
    return this.deps.runs.start(
      `Clone ${repos.length} repositor${repos.length === 1 ? "y" : "ies"}`,
      actor,
      async (ctx) => {
        const authed: string[] = []
        for (const host of ["github.com", "gitlab.com"] as const) {
          if (!repos.some((r) => r.target.host === host)) continue
          if (!(await this.deps.clis.user(HOST_CLI[host]))) continue
          authed.push(host)
          await this.deps.clis.useForGit(HOST_CLI[host])
        }
        // One repo that fails must not stop the others.
        const failed: string[] = []
        const queue = [...repos]
        const worker = async () => {
          for (let next = queue.shift(); next && !ctx.signal.aborted; next = queue.shift()) {
            const { url, target } = next
            await ctx
              .step(target.fullName, (log) =>
                this.cloneOne(
                  cloneUrl(url, target, authed),
                  target,
                  ctx.signal,
                  log,
                  shared.get(url),
                ),
              )
              .catch(() => failed.push(target.fullName))
          }
        }
        await Promise.all(Array.from({ length: CLONES_AT_ONCE }, worker))
        if (ctx.signal.aborted) throw new Error("Stopped.")
        if (failed.length)
          throw new Error(
            `${repos.length - failed.length} of ${repos.length} cloned. Not cloned: ${failed.join(", ")}.`,
          )
      },
    )
  }

  private async cloneOne(
    url: string,
    target: { host: string; fullName: string },
    signal: AbortSignal,
    log: StepLog,
    shared?: SharedPlace,
  ) {
    const dir = join(this.deps.work, target.host, target.fullName)
    const opts = {
      // Never ask on a terminal nobody sees.
      env: { ...this.env(), GIT_TERMINAL_PROMPT: "0" },
      signal,
      timeoutMs: 30 * 60_000,
      onLine: (l: string, s: "stdout" | "stderr") => log(`${l}\n`, s),
    }
    if (existsSync(join(dir, ".git"))) {
      log("already cloned, fetching\n")
      await execOk(["git", "-C", dir, "fetch", "--all", "--prune"], opts)
      return
    }
    await mkdir(join(dir, ".."), { recursive: true })
    this.arriving.set(dir, { path: dir, fullName: target.fullName })
    await execOk(["git", "clone", "--progress", url, dir], opts).finally(() =>
      this.arriving.delete(dir),
    )
    await this.announce(target.fullName.split("/").at(-1) ?? target.fullName, dir, shared)
  }

  /** One after the other: each one changes the same list of projects. */
  private announce(name: string, dir: string, shared?: SharedPlace) {
    const done = this.announced.then(() => this.deps.onCloned?.(name, dir, shared))
    this.announced = done.catch(() => undefined)
    return done
  }
}
