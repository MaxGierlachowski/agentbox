import { expect, test } from "bun:test"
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
