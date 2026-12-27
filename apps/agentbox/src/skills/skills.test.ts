import { afterEach, beforeEach, expect, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { execOk } from "../exec"
import { detectRepo } from "./detect"
import { choiceFile, isOurLink, linkRepoSkills, repoSkillsHook, skillStore } from "./repo-links"

let home: string

const write = (path: string, text = "") => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
const git = async (cwd: string, ...args: string[]) =>
  (await execOk(["git", "-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t.test", ...args]))
    .stdout
const repo = async (name: string) => {
  const dir = join(home, "work", name)
  write(join(dir, "README.md"), name)
  await git(dir, "init", "-q")
  await git(dir, "add", ".")
  await git(dir, "commit", "-qm", "first")
  return dir
}
const skillsIn = (dir: string) => {
  const folder = join(dir, ".claude", "skills")
  return existsSync(folder) ? readdirSync(folder).sort() : []
}
const choose = (repos: Record<string, string[]>, everywhere: string[] = []) =>
  write(choiceFile(home), JSON.stringify({ everywhere, repos }))

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "skills-")))
  for (const name of ["a", "b", "c"]) write(join(skillStore(home), name, "SKILL.md"), name)
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

test("six repositories, six combinations, and git sees none of it", async () => {
  const sets = [["a"], ["b"], ["c"], ["a", "b"], ["b", "c"], ["a", "b", "c"]]
  const dirs = await Promise.all(sets.map((_, i) => repo(`r${i}`)))
  choose(Object.fromEntries(dirs.map((dir, i) => [dir, sets[i] ?? []])))
  for (const [i, dir] of dirs.entries()) {
    expect(await linkRepoSkills(home, dir)).toBe(true)
    expect(skillsIn(dir)).toEqual(sets[i] as string[])
    expect(await git(dir, "status", "--porcelain")).toBe("")
    expect(await linkRepoSkills(home, dir)).toBe(false)
  }
})

test("a worktree gets the skills of its repository, a change takes the old ones away", async () => {
  const dir = await repo("app")
  const tree = join(home, "trees", "app-1")
  await git(dir, "worktree", "add", "-q", tree)
  choose({ [dir]: ["a", "b"] })
  await linkRepoSkills(home, tree)
  expect(skillsIn(tree)).toEqual(["a", "b"])
  choose({ [dir]: ["c"] })
  await linkRepoSkills(home, tree)
  expect(skillsIn(tree)).toEqual(["c"])
  expect(isOurLink(home, join(tree, ".claude/skills/c"))).toBe(true)
  expect(await git(tree, "status", "--porcelain")).toBe("")
})

test("skills and ignore rules of the repository itself stay", async () => {
  const dir = await repo("app")
  write(join(dir, ".claude/skills/a/SKILL.md"), "theirs")
  await git(dir, "add", ".")
  await git(dir, "commit", "-qm", "own skill")
  write(join(dir, ".git/info/exclude"), "secret.txt")
  choose({}, ["a", "b"])
  await linkRepoSkills(home, dir)
  expect(readFileSync(join(dir, ".claude/skills/a/SKILL.md"), "utf8")).toBe("theirs")
  expect(skillsIn(dir)).toEqual(["a", "b"])
  expect(readFileSync(join(dir, ".git/info/exclude"), "utf8")).toStartWith("secret.txt\n")
  expect(await git(dir, "status", "--porcelain")).toBe("")
})

test("the hook stays quiet outside of a repository and without a choice", async () => {
  expect(await repoSkillsHook(home, JSON.stringify({ cwd: home }))).toBeNull()
  choose({}, ["a"])
  expect(await repoSkillsHook(home, JSON.stringify({ cwd: home }))).toBeNull()
  const dir = await repo("app")
  expect(await repoSkillsHook(home, JSON.stringify({ cwd: dir }))).toContain("reloadSkills")
})

test("a repository is recognised by its files", () => {
  const dir = join(home, "x")
  const facts = () => {
    const { kind, tech } = detectRepo(dir)
    return { kind, tech }
  }
  expect(facts()).toEqual({ kind: "other", tech: [] })
  write(join(dir, "main.tf"))
  expect(facts()).toEqual({ kind: "infra", tech: ["Terraform"] })
  write(join(dir, "server/pyproject.toml"), 'dependencies = ["fastapi>=0.1"]')
  expect(facts()).toEqual({ kind: "api", tech: ["FastAPI", "Terraform"] })
  write(
    join(dir, "apps/web/package.json"),
    JSON.stringify({ dependencies: { next: "1", react: "1" }, devDependencies: { vitest: "1" } }),
  )
  expect(facts()).toEqual({ kind: "web", tech: ["Next.js", "FastAPI", "Vitest", "Terraform"] })
  expect(detectRepo(dir).suggested).toContain("skill.frontend-design")
})
