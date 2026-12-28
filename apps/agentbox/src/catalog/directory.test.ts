import { expect, test } from "bun:test"
import { RoleId } from "@workspace/contract"
import { openDb } from "@workspace/infra/db"
import { Kv } from "../kv"
import { Directory } from "./directory"
import { CatalogService } from "./service"
import { SkillRepos } from "./skill-repos"

function box(installed: string[] = [], roles: RoleId[] = []) {
  const kv = new Kv(openDb(":memory:"))
  const catalog = new CatalogService(kv, () => new Set(installed))
  const toolkit = {
    readSkill: async () => ({ text: "", files: [] }),
    viaCloud: () => false,
    isAgentsOnly: () => false,
    usedBy: () => ["ace" as const],
    skills: () => [],
  }
  const work = () => ({ roles, repos: [] })
  return new Directory({ catalog, kv, repos: new SkillRepos("/tmp"), toolkit, work })
}

test("without a search the well known services come first, all from our own catalog", async () => {
  const { hits, offline } = await box().find({ q: "", kind: "mcp" })
  expect(offline).toBe(false)
  expect(hits.slice(0, 3).map((h) => h.name)).toEqual(["GitHub", "Notion", "Linear"])
  expect(hits.every((h) => h.trust === "verified")).toBe(true)
})

test("tells what the box has and who may use it", async () => {
  const fresh = await box().look("mcp.notion")
  expect(fresh).toMatchObject({ installed: false, installedVersion: null, targets: ["ace"] })
  expect(fresh.accept).toBeNull()
})

test("every kind of work gets three to five apps, none of them connected already", async () => {
  for (const role of [undefined, ...RoleId.options]) {
    const apps = await box(["mcp.sentry"], role && [role]).fitting()
    expect(apps.length).toBeGreaterThanOrEqual(3)
    expect(apps.length).toBeLessThanOrEqual(5)
    expect(apps.map((a) => a.id)).not.toContain("mcp.sentry")
  }
})
