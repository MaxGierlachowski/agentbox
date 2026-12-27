import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs"
import { mkdir, rm, symlink, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { exec } from "../exec"

/** Where the box keeps the skills of the coding agents and what each repository gets. */
export const skillStore = (home: string) => join(home, ".local", "share", "agentbox", "skills")
export const choiceFile = (home: string) => join(dirname(skillStore(home)), "repo-skills.json")

export interface RepoChoice {
  /** For repositories the owner has not chosen for. */
  everywhere: string[]
  /** Path of a repository → names of skills. */
  repos: Record<string, string[]>
}

const START = "# agentbox: skills the owner chose for the coding agents"
const END = "# agentbox: end"

export function readChoice(home: string): RepoChoice | null {
  const file = choiceFile(home)
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as RepoChoice) : null
}

/**
 * Gives the working copy in `cwd` its skills, before a coding agent starts there: links in
 * `.claude/skills` that git does not see. What the repository brings itself always stays.
 * Returns whether anything changed.
 */
export async function linkRepoSkills(home: string, cwd: string) {
  const choice = readChoice(home)
  if (!choice) return false
  const git = (...args: string[]) => exec(["git", "-C", cwd, "rev-parse", ...args])
  const top = (await git("--show-toplevel")).stdout.trim()
  // A worktree of a coding agent lies elsewhere, but shares this folder with its repository.
  const common = (await git("--path-format=absolute", "--git-common-dir")).stdout.trim()
  if (!top || !common) return false
  const store = skillStore(home)
  const wanted = (choice.repos[dirname(common)] ?? choice.everywhere).filter((name) =>
    existsSync(join(store, name)),
  )
  const dir = join(top, ".claude", "skills")
  const linkOf = (name: string) => {
    const path = join(dir, name)
    const isLink = lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()
    return isLink ? readlinkSync(path) : null
  }
  const ours = (existsSync(dir) ? readdirSync(dir) : []).filter((name) =>
    linkOf(name)?.startsWith(`${store}/`),
  )
  const old = ours.filter((name) => !wanted.includes(name))
  const missing = wanted.filter((name) => !lstatSync(join(dir, name), { throwIfNoEntry: false }))
  // First hidden from git, then linked: nobody can commit one by accident in between.
  if (wanted.length) await hide(common, [...wanted, ...ours])
  for (const name of old) await rm(join(dir, name))
  if (missing.length) await mkdir(dir, { recursive: true })
  for (const name of missing) await symlink(join(store, name), join(dir, name))
  return old.length + missing.length > 0
}

/** Lists the links in the repository's own ignore list, which is never committed. */
async function hide(gitDir: string, names: string[]) {
  const file = join(gitDir, "info", "exclude")
  const text = existsSync(file) ? readFileSync(file, "utf8") : ""
  const [before = "", rest = ""] = text.split(`${START}\n`)
  const after = rest.split(`${END}\n`)[1] ?? ""
  // Worktrees share the file, so what another one still needs stays in it.
  const known = (rest.split(END)[0] ?? "").split("\n").filter(Boolean)
  const lines = [...new Set([...known, ...names.map((name) => `/.claude/skills/${name}`)])].sort()
  const head = before && !before.endsWith("\n") ? `${before}\n` : before
  const next = `${head}${START}\n${lines.join("\n")}\n${END}\n${after}`
  if (next === text) return
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, next)
}

/** `agentbox repo-skills`: Claude Code runs it at the start of every session (SessionStart hook). */
export async function repoSkillsHook(home: string, input: string) {
  const { cwd } = JSON.parse(input) as { cwd?: string }
  if (!cwd || !(await linkRepoSkills(home, cwd))) return null
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: "SessionStart", reloadSkills: true },
  })
}

export const isOurLink = (home: string, path: string) =>
  lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true &&
  readlinkSync(path).startsWith(`${skillStore(home)}/`)
