import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { loadConfig, paths } from "../config"
import { claudeAiSettings, PRIVATE_TOOLS, writeTrusted } from "../paseo/trust"
import { writeClaudePolicy } from "./claude-policy"

let dir: string
afterEach(() => rmSync(dir, { recursive: true, force: true }))

test("the box's rules follow the owner's list, and ask for everything without one", async () => {
  dir = mkdtempSync(join(tmpdir(), "policy-"))
  const config = loadConfig("production", { dataDir: dir, etcDir: dir, runtimeDir: dir, home: dir })
  mkdirSync(join(dir, "state"))
  const file = join(dir, "claude-code", "managed-settings.d", "50-agentbox.json")
  const read = () => JSON.parse(readFileSync(file, "utf8"))

  expect(await writeClaudePolicy(config, file)).toBe(true)
  expect(read()).toEqual({ permissions: { ask: [PRIVATE_TOOLS] } })
  expect(statSync(file).mode & 0o777).toBe(0o644)
  expect(await writeClaudePolicy(config, file)).toBe(false)

  await writeTrusted(paths(config).trustedConnections, ["Doop VPS (Design)"])
  expect(await writeClaudePolicy(config, file)).toBe(true)
  expect(read()).toEqual(claudeAiSettings(["Doop VPS (Design)"]))
  expect(read().permissions).toEqual({ allow: ["mcp__claude_ai_Doop_VPS_Design"] })

  rmSync(paths(config).trustedConnections)
  await writeClaudePolicy(config, file)
  expect(read()).toEqual({ permissions: { ask: [PRIVATE_TOOLS] } })
})

test("an update replaces the many rules an earlier version wrote", async () => {
  dir = mkdtempSync(join(tmpdir(), "policy-"))
  const config = loadConfig("production", { dataDir: dir, etcDir: dir, runtimeDir: dir, home: dir })
  mkdirSync(join(dir, "state"))
  const file = join(dir, "claude-code", "managed-settings.d", "50-agentbox.json")
  mkdirSync(join(dir, "claude-code", "managed-settings.d"), { recursive: true })
  const old = Array.from({ length: 20_000 }, (_, i) => `mcp__claude_ai_${i}*`)
  writeFileSync(
    file,
    JSON.stringify({ permissions: { ask: old, allow: ["mcp__claude_ai_Notion"] } }),
  )
  await writeTrusted(paths(config).trustedConnections, ["Notion"])
  expect(await writeClaudePolicy(config, file)).toBe(true)
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(claudeAiSettings(["Notion"]))
})
