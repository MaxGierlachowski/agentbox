import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { appsOf, fittingApps } from "./fitting"

const work = mkdtempSync(join(tmpdir(), "fitting-"))
function repo(name: string, files: Record<string, string>) {
  for (const [file, text] of Object.entries(files)) {
    const path = join(work, name, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
  }
  return { path: join(work, name), fullName: `ada/${name}` }
}
const deps = (...names: string[]) =>
  JSON.stringify({ dependencies: Object.fromEntries(names.map((n) => [n, "1"])) })

test("what the code uses comes first with its repository, then what fits the work", async () => {
  const shop = repo("shop", {
    "package.json": deps("react"),
    "apps/web/package.json": deps("@sentry/nextjs"),
    "apps/api/package.json": deps("pg", "stripe"),
    "node_modules/x/package.json": deps("posthog-js"),
  })
  const api = repo("api", { "requirements.txt": "django==5\npsycopg[binary]==3\n" })
  expect(await appsOf(shop.path)).toEqual(["sentry", "postgres", "stripe"])
  expect(await fittingApps(["developer"], [shop, api], (id) => id !== "mcp.stripe")).toEqual([
    { id: "mcp.postgres", repo: "ada/shop" },
    { id: "mcp.sentry", repo: "ada/shop" },
    { id: "mcp.figma", repo: null },
    { id: "mcp.linear", repo: null },
  ])
  rmSync(work, { recursive: true })
})
