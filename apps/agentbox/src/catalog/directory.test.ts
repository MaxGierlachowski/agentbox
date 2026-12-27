import { expect, test } from "bun:test"
import { openDb } from "@workspace/infra/db"
import { Kv } from "../kv"
import { Directory } from "./directory"
import { CatalogService } from "./service"
import { SkillRepos } from "./skill-repos"

function box(installed: string[] = []) {
  const kv = new Kv(openDb(":memory:"))
  const catalog = new CatalogService(kv, () => new Set(installed))
  const toolkit = {
    readSkill: async () => ({ text: "", files: [] }),
    viaCloud: () => false,
    usedBy: () => ["ace" as const],
    skills: () => [],
  }
  return new Directory({ catalog, kv, repos: new SkillRepos("/tmp"), toolkit })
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
