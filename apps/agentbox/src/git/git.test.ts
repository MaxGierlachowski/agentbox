import { expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { chmod, mkdir, mkdtemp, realpath } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { openDb } from "@workspace/infra/db"
import { execOk } from "../exec"
import { Kv } from "../kv"
import { noreplyIdentity } from "./clis"
import { cloneUrl, GitService, parseRepoUrl } from "./git"

const target = (url: string) => {
  const t = parseRepoUrl(url)
  if (!t) throw new Error("no target")
  return t
}

test("a signed-in host is cloned over HTTPS, others as given", () => {
  const ssh = "git@github.com:acme/web.git"
  expect(cloneUrl(ssh, target(ssh), ["github.com"])).toBe("https://github.com/acme/web.git")
  expect(cloneUrl(ssh, target(ssh), [])).toBe(ssh)
  const own = "git@git.acme.dev:team/app.git"
  expect(cloneUrl(own, target(own), ["github.com"])).toBe(own)
})

test("the commit identity uses GitHub's private address", () => {
  expect(noreplyIdentity({ id: 7, login: "ada", name: null })).toEqual({
    name: "ada",
    email: "7+ada@users.noreply.github.com",
  })
  expect(noreplyIdentity({ id: 7, login: "ada", name: "Ada L" }).name).toBe("Ada L")
})

test("an address with a token inside is refused without repeating it", () => {
  const git = new GitService({} as never)
  for (const url of ["https://ghp_secret@github.com/a/b", " HTTPS://me:glpat@gitlab.com/a/b.git"])
    expect(() => git.clone([url], "me")).toThrow(
      /^Sign in to GitHub or GitLab instead of putting a token into the address\.$/,
    )
})

async function box() {
  const home = await realpath(await mkdtemp(join(tmpdir(), "git-")))
  const removed: string[] = []
  const agents: { id: string; name: string; cwd: string }[] = []
  const git = new GitService({
    home,
    work: join(home, "work"),
    kv: new Kv(openDb(":memory:")),
    clis: { user: async () => null },
    agents: async () => agents,
    onRemoved: async (dir: string) => removed.push(dir),
  } as never)
  await git.setIdentity({ name: "Ada", email: "ada@example.com" })
  const run = (cwd: string, ...args: string[]) =>
    execOk(["git", "-C", cwd, ...args], { env: { HOME: home } })
  return { home, git, removed, agents, run }
}

/** A clone at work/github.com/ada/web with everything pushed. */
async function clone({ home, run }: Awaited<ReturnType<typeof box>>) {
  const origin = join(home, "origin.git")
  const dir = join(home, "work/github.com/ada/web")
  await mkdir(join(dir, ".."), { recursive: true })
  await run(home, "init", "-q", "--bare", origin)
  await run(home, "clone", "-q", origin, dir)
  await Bun.write(join(dir, ".gitignore"), ".env\nnode_modules/\n")
  await run(dir, "add", ".")
  await run(dir, "commit", "-qm", "First")
  await run(dir, "push", "-q", "origin", "HEAD")
  return dir
}

test("a clone is deleted on the second call only, and its project goes too", async () => {
  const b = await box()
  const dir = await clone(b)
  const nothing = {
    changedFiles: 0,
    unpushedCommits: 0,
    stashes: 0,
    ignored: [],
    worktrees: [],
    agents: [],
  }
  const first = await b.git.remove(dir)
  expect(first).toEqual({ done: false, confirm: expect.any(String), ...nothing })
  expect(existsSync(dir)).toBe(true)
  expect(await b.git.remove(dir, first.confirm ?? "")).toEqual({
    done: true,
    confirm: null,
    ...nothing,
  })
  expect(existsSync(dir)).toBe(false)
  expect(b.removed).toEqual([dir])
  expect(existsSync(join(b.home, "origin.git"))).toBe(true)
})

test("everything that is only on the box is counted, and newer work asks again", async () => {
  const b = await box()
  const dir = await clone(b)
  const before = await b.git.remove(dir)

  await Bun.write(join(dir, "stashed.txt"), "x")
  await b.run(dir, "stash", "-u", "-q")
  await Bun.write(join(dir, "a.txt"), "x")
  await b.run(dir, "add", ".")
  await b.run(dir, "commit", "-qm", "Only here")
  await Bun.write(join(dir, "new file.txt"), "x")
  await Bun.write(join(dir, ".env"), "KEY=1")
  await Bun.write(join(dir, "node_modules/x/index.js"), "x")
  // An agent's working copy: a commit on no branch, and an open change.
  const tree = join(b.home, "agent copy")
  await b.run(dir, "worktree", "add", "-q", "--detach", tree)
  await Bun.write(join(tree, "b.txt"), "x")
  await b.run(tree, "add", ".")
  await b.run(tree, "commit", "-qm", "Agent")
  await Bun.write(join(tree, "c.txt"), "x")

  const now = await b.git.remove(dir, before.confirm ?? "")
  expect(now).toMatchObject({
    done: false,
    changedFiles: 2,
    unpushedCommits: 2,
    stashes: 1,
    ignored: [".env", "node_modules/"],
    worktrees: [tree],
  })
  expect(existsSync(dir)).toBe(true)
  expect((await b.git.remove(dir, now.confirm ?? "")).done).toBe(true)
  expect([existsSync(dir), existsSync(tree)]).toEqual([false, false])
})

test("an agent at work in the project is named, and one that starts later asks again", async () => {
  const b = await box()
  const dir = await clone(b)
  b.agents.push({ id: "1", name: "Next door", cwd: `${dir}-2` })
  const quiet = await b.git.remove(dir)
  expect(quiet.agents).toEqual([])
  b.agents.push({ id: "2", name: "Fix login", cwd: join(dir, "src") })
  const busy = await b.git.remove(dir, quiet.confirm ?? "")
  expect(busy).toMatchObject({ done: false, agents: ["Fix login"] })
  expect((await b.git.remove(dir, busy.confirm ?? "")).done).toBe(true)
})

test("an unknown answer about agents is not a no", async () => {
  const b = await box()
  const dir = await clone(b)
  const git = new GitService({ ...b.git["deps"], agents: () => Promise.reject(new Error("down")) })
  expect(await git.remove(dir)).toMatchObject({ done: false, agents: null })
})

test("only a clone below the work folder can be deleted", async () => {
  const b = await box()
  const dir = await clone(b)
  const { confirm } = await b.git.remove(dir)
  for (const path of [b.home, join(b.home, "work"), `${dir}/`, `${dir}/../web`, "/", ""])
    await expect(b.git.remove(path, confirm ?? "")).rejects.toThrow("No such project here.")
  const copy = join(b.home, "work/copy")
  await b.run(dir, "worktree", "add", "-q", "--detach", copy)
  await expect(b.git.remove(copy)).rejects.toThrow("working copy of another project")
  expect(existsSync(dir)).toBe(true)
})

test("a new key takes the old one's place once the owner confirmed that key", async () => {
  const b = await box()
  await expect(b.git.sshReplace()).rejects.toThrow("Generate a key first")
  const old = await b.git.sshGenerate()
  const first = await b.git.sshReplace("something else")
  expect(first).toMatchObject({ done: false, confirm: old.fingerprint, manual: [], ssh: old })
  const second = await b.git.sshReplace(old.fingerprint ?? "")
  expect(second.done).toBe(true)
  expect(second.ssh.fingerprint).not.toBe(old.fingerprint)
  expect(await b.git.sshStatus()).toEqual(second.ssh)
  // A second tap with the same answer changes nothing.
  expect((await b.git.sshReplace(old.fingerprint ?? "")).ssh).toEqual(second.ssh)
})

test("the key check tells an unknown key from a host that does not answer", async () => {
  const b = await box()
  const bin = join(b.home, "bin")
  b.git["env"] = () => ({ HOME: b.home, PATH: `${bin}:${process.env.PATH}` })
  const answer = async (script: string) => {
    await Bun.write(join(bin, "ssh"), `#!/bin/sh\n${script}\n`)
    await chmod(join(bin, "ssh"), 0o755)
    const { reachable, registered } = await b.git.sshCheck("bitbucket.org")
    return [reachable, registered["bitbucket.org"]]
  }
  expect(await answer("exit 0")).toEqual([true, true])
  expect(await answer("echo 'Connection timed out' >&2; exit 255")).toEqual([false, true])
  const denied = "echo 'git@bitbucket.org: Permission denied (publickey).' >&2; exit 255"
  expect(await answer(denied)).toEqual([true, false])
  expect(await answer("echo 'Could not resolve hostname' >&2; exit 255")).toEqual([false, false])
})
