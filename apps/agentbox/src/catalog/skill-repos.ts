import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, readdir, readFile } from "node:fs/promises"
import { basename, join } from "node:path"
import { parse } from "yaml"
import { execOk } from "../exec"

export const shortHash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 6)

const MAX_SKILLS = 200
const FOLDER = /^[A-Za-z0-9][\w.-]{0,63}$/

export interface RepoSkill {
  /** Folder in the repository. */
  path: string
  name: string
  description: string
}

/** The header of a SKILL.md. */
export function skillHeader(text: string): { name?: string; description?: string } {
  const header = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1]
  try {
    const { name, description } = parse(header ?? "{}") ?? {}
    return {
      ...(typeof name === "string" && { name }),
      ...(typeof description === "string" && { description }),
    }
  } catch {
    return {}
  }
}

/** Skills in public Git repositories, always at one exact commit. Nothing of them is ever run here. */
export class SkillRepos {
  constructor(private readonly cacheDir: string) {}

  private git(args: string[], signal?: AbortSignal) {
    return execOk(["git", ...args], {
      timeoutMs: 120_000,
      signal,
      // Only https, and never a question nobody sees.
      env: { GIT_ALLOW_PROTOCOL: "https", GIT_TERMINAL_PROMPT: "0" },
    })
  }

  /** The commit that is current now. */
  async head(repo: string) {
    const { stdout } = await this.git(["ls-remote", repo, "HEAD"])
    const sha = stdout.match(/^[0-9a-f]{40}/)?.[0]
    if (!sha) throw new Error("This repository is empty.")
    return sha
  }

  private async fetched(repo: string, sha: string, signal?: AbortSignal) {
    const dir = join(this.cacheDir, "git", sha)
    if (!existsSync(join(dir, ".git", "FETCH_HEAD"))) {
      await mkdir(dir, { recursive: true })
      await this.git(["init", "-q", dir])
      await this.git(["-C", dir, "config", "remote.origin.url", repo])
      await this.git(["-C", dir, "config", "remote.origin.promisor", "true"])
      const args = ["-q", "--depth", "1", "--filter=blob:none", "origin", sha]
      await this.git(["-C", dir, "fetch", ...args], signal)
    }
    return dir
  }

  /** Copies the folder to the box and answers where it lies. */
  async folder(repo: string, sha: string, path: string, signal?: AbortSignal) {
    const dir = await this.fetched(repo, sha, signal)
    const folder = join(dir, path)
    // Also when SKILL.md is there: list() fetches nothing else.
    await this.git(["-C", dir, "checkout", "-q", sha, "--", path], signal)
    const files = await readdir(folder, { recursive: true, withFileTypes: true })
    // A link could point at any file of the box.
    if (files.some((f) => f.isSymbolicLink())) throw new Error("This skill contains links.")
    return folder
  }

  async read(repo: string, sha: string, path: string) {
    const folder = await this.folder(repo, sha, path)
    const files = await readdir(folder, { recursive: true, withFileTypes: true })
    return {
      text: await readFile(join(folder, "SKILL.md"), "utf8"),
      files: files
        .filter((f) => f.isFile())
        .map((f) => join(f.parentPath, f.name).slice(folder.length + 1))
        .sort(),
    }
  }

  /** All skills of a repository. */
  async list(repo: string, sha: string): Promise<RepoSkill[]> {
    const dir = await this.fetched(repo, sha)
    const { stdout } = await this.git(["-C", dir, "ls-tree", "-r", "-z", "--name-only", sha])
    const files = stdout
      .split("\0")
      .filter((f) => f.endsWith("/SKILL.md") && FOLDER.test(basename(f.slice(0, -9))))
      .slice(0, MAX_SKILLS)
    if (!files.length) return []
    await this.git(["-C", dir, "checkout", "-q", sha, "--", ...files])
    return Promise.all(
      files.map(async (file) => {
        const path = file.slice(0, -9)
        const { name, description } = skillHeader(await readFile(join(dir, file), "utf8"))
        return { path, name: name ?? basename(path), description: description ?? "" }
      }),
    )
  }
}
