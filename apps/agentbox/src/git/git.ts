import { hostname } from "node:os"
import { join } from "node:path"
import type { RemoteRepo, SshStatus } from "@workspace/contract"
import { agentExec, agentExecOk, agentFs, agentRunSync } from "../agent"
import { exec } from "../exec"
import type { Kv } from "../kv"
import type { RunService } from "../runs/service"
import type { CliService } from "./clis"

type GitHost = "github.com" | "gitlab.com"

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

export class GitService {
  constructor(
    private readonly deps: {
      home: string
      work: string
      runs: RunService
      clis: CliService
      kv: Kv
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
      await agentExec(["git", "config", "--global", "user.name"], { env: this.env() })
    ).stdout.trim()
    const email = (
      await agentExec(["git", "config", "--global", "user.email"], { env: this.env() })
    ).stdout.trim()
    return name && email ? { name, email } : null
  }

  async setIdentity(id: { name: string; email: string }) {
    const git = (args: string[]) =>
      agentExecOk(["git", "config", "--global", ...args], { env: this.env() })
    await git(["user.name", id.name])
    await git(["user.email", id.email])
    await git(["init.defaultBranch", "main"])
    return id
  }

  async sshStatus(): Promise<SshStatus> {
    const pubPath = `${this.keyPath}.pub`
    const publicKey = agentFs.read(pubPath)?.trim() || null
    let fingerprint: string | null = null
    if (publicKey) {
      const r = await exec(["ssh-keygen", "-lf", "-"], { stdin: `${publicKey}\n` })
      fingerprint = r.stdout.split(" ")[1] ?? null
    }
    const registered = this.deps.kv.get<Record<GitHost, boolean>>("ssh.registered") ?? {
      "github.com": false,
      "gitlab.com": false,
    }
    return { publicKey, fingerprint, registered }
  }

  async sshGenerate() {
    await agentFs.mkdir(this.sshDir)
    if (!agentFs.exists(this.keyPath)) {
      await agentExecOk([
        "ssh-keygen",
        "-t",
        "ed25519",
        "-N",
        "",
        "-C",
        `agentbox@${hostname()}`,
        "-f",
        this.keyPath,
      ])
    }
    // First connection to a new host must not prompt (agents run unattended).
    const config = join(this.sshDir, "config")
    if (!agentFs.exists(config))
      await agentFs.write(
        config,
        "Host *\n  StrictHostKeyChecking accept-new\n  IdentityFile ~/.ssh/id_ed25519\n",
        0o600,
      )
    return this.sshStatus()
  }

  async sshRegister(host: GitHost) {
    const status = await this.sshStatus()
    if (!status.publicKey) throw new Error("Generate a key first")
    const title = `agentbox ${hostname()}`
    const pub = `${this.keyPath}.pub`
    const argv =
      host === "github.com"
        ? ["gh", "ssh-key", "add", pub, "--title", title, "--type", "authentication"]
        : ["glab", "ssh-key", "add", pub, "--title", title]
    const r = await agentExec(argv, { env: this.env(), timeoutMs: 30_000 })
    // "already exists" counts as registered.
    if (r.code !== 0 && !/already|exists|taken/i.test(r.stdout + r.stderr))
      throw new Error(`Could not add the key: ${(r.stderr || r.stdout).trim().slice(0, 300)}`)
    this.deps.kv.set("ssh.registered", { ...status.registered, [host]: true })
    return this.sshStatus()
  }

  /** Tells whether host/fullName is cloned; one listing per call of listRemote. */
  private clonedCheck() {
    const local = new Set(this.listLocal().map((r) => r.path))
    return (host: string, fullName: string) => local.has(join(this.deps.work, host, fullName))
  }

  async listRemote(host: GitHost): Promise<RemoteRepo[]> {
    const cloned = this.clonedCheck()
    if (host === "github.com") {
      const r = await agentExecOk(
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
        cloned: cloned(host, x.full_name),
      }))
    }
    const r = await agentExecOk(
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
      cloned: cloned(host, x.path_with_namespace),
    }))
  }

  /** Repositories under ~/work/<host>/<owner>/<repo> (one `find` as the agent, up to 5 levels). */
  listLocal() {
    const w = this.deps.work
    const found = agentRunSync(
      // biome-ignore format: one find expression
      ["find", w, "-mindepth", "1", "-maxdepth", "6", "-name", ".git", "-print", "-prune", "-o", "-name", ".*", "-prune"],
    )
    return repoRoots(w, found.stdout)
  }

  clone(urls: string[], actor: string) {
    const parsed = urls.map((u) => ({ url: u, target: parseRepoUrl(u) }))
    const bad = parsed.find((p) => !p.target)
    if (bad) throw new Error(`Not a repository URL: ${bad.url}`)
    return this.deps.runs.start(
      `Clone ${urls.length} repositor${urls.length === 1 ? "y" : "ies"}`,
      actor,
      async (ctx) => {
        for (const { url, target } of parsed) {
          if (!target) continue
          const dir = join(this.deps.work, target.host, target.fullName)
          await ctx.step(target.fullName, async () => {
            if (agentFs.exists(join(dir, ".git"))) {
              ctx.log("already cloned, fetching\n")
              await agentExecOk(["git", "-C", dir, "fetch", "--all", "--prune"], {
                env: this.env(),
                signal: ctx.signal,
                onLine: (l, s) => ctx.log(`${l}\n`, s),
              })
              return
            }
            await agentFs.mkdir(join(dir, ".."))
            await agentExecOk(["git", "clone", "--progress", url, dir], {
              env: { ...this.env(), GIT_TERMINAL_PROMPT: "0" },
              signal: ctx.signal,
              timeoutMs: 30 * 60_000,
              onLine: (l, s) => ctx.log(`${l}\n`, s),
            })
          })
        }
      },
    )
  }
}

/**
 * Repo roots from the `.git` entries `find` printed: the outermost per path (nested repos,
 * submodules and vendored checkouts belong to it), as <host>/<owner/…/repo> below `work`.
 */
export function repoRoots(work: string, found: string) {
  const dirs = [
    ...new Set(
      found
        .split("\n")
        .filter((p) => p.endsWith("/.git") && p.startsWith(`${work}/`))
        .map((p) => p.slice(0, -"/.git".length)),
    ),
  ].sort()
  const roots: string[] = []
  for (const d of dirs) if (!roots.some((r) => d.startsWith(`${r}/`))) roots.push(d)
  return roots.map((path) => {
    const rel = path.slice(work.length + 1).split("/")
    return { path, host: rel[0] ?? "", fullName: rel.slice(1).join("/") }
  })
}
