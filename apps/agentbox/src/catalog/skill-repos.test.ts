import { expect, test } from "bun:test"
import { mkdtemp, rename } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { $ } from "bun"
import { SkillRepos } from "./skill-repos"

test("a skill comes with all its files, also after the repository was listed", async () => {
  const cache = await mkdtemp(join(tmpdir(), "skill-repos-"))
  const repo = join(cache, "git", "new")
  await Bun.write(join(repo, "skills/a/SKILL.md"), "---\nname: a\ndescription: Does a\n---\n")
  await Bun.write(join(repo, "skills/a/rules/one.md"), "one")
  const git = ["git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com"]
  await $`${git} init -q && ${git} add . && ${git} commit -qm a && ${git} rm -qr .`
  const sha = (await $`${git} rev-parse HEAD`.text()).trim()
  // As if it had been fetched.
  await Bun.write(join(repo, ".git/FETCH_HEAD"), sha)
  await rename(repo, join(cache, "git", sha))

  const repos = new SkillRepos(cache)
  expect(await repos.list("https://example.com/r", sha)).toEqual([
    { path: "skills/a", name: "a", description: "Does a" },
  ])
  const { files } = await repos.read("https://example.com/r", sha, "skills/a")
  expect(files).toEqual(["SKILL.md", "rules/one.md"])
})
