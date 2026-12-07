import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { GitService, repoRoots } from "./git"

let work: string
beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), "agentbox-work-"))
})
afterEach(() => rm(work, { recursive: true, force: true }))

test("repoRoots keeps the outermost repo per path", () => {
  const found = [
    `${work}/github.com/acme/api/.git`,
    `${work}/github.com/acme/api/vendor/lib/.git`,
    `${work}/gitlab.com/group/sub/app/.git`,
    "/elsewhere/x/.git",
    "",
  ].join("\n")
  expect(repoRoots(work, found)).toEqual([
    { path: `${work}/github.com/acme/api`, host: "github.com", fullName: "acme/api" },
    { path: `${work}/gitlab.com/group/sub/app`, host: "gitlab.com", fullName: "group/sub/app" },
  ])
})

test("listLocal finds clones (also submodule-style .git files), skips dot directories", async () => {
  await mkdir(join(work, "github.com/acme/api/.git"), { recursive: true })
  await mkdir(join(work, "github.com/acme/api/node_modules/dep/.git"), { recursive: true })
  await mkdir(join(work, "gitlab.com/g/tool"), { recursive: true })
  await writeFile(join(work, "gitlab.com/g/tool/.git"), "gitdir: ../.modules/tool\n")
  await mkdir(join(work, ".cache/github.com/x/y/.git"), { recursive: true })
  const git = new GitService({ home: work, work } as ConstructorParameters<typeof GitService>[0])
  expect(git.listLocal().map((r) => `${r.host} ${r.fullName}`)).toEqual([
    "github.com acme/api",
    "gitlab.com g/tool",
  ])
})
