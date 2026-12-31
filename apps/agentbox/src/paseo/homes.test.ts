import { afterEach, beforeEach, expect, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { openDb } from "@workspace/infra/db"
import { Kv } from "../kv"
import { PaseoConfig } from "./accounts"
import { AgentHomes, PRIVATE_TOOLS, parseConnections } from "./homes"
import { claudeAiRules } from "./trust"

let home: string
let paseo: PaseoConfig
let servers: Record<string, Record<string, unknown>>
let output: string
let reads: number
let homes: AgentHomes
let boxSkills: string[]
let hook: string | null
let policies: number

const account = async (id: string) => {
  const configDir = join(home, ".claude-accounts", id)
  mkdirSync(configDir, { recursive: true })
  await paseo.upsertAccount({ id, label: id, enabled: false, configDir })
  return configDir
}
const addSkill = (name: string) => {
  const dir = join(home, ".claude", "skills", name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "SKILL.md"), name)
}
const json = (...path: string[]) => JSON.parse(readFileSync(join(...path), "utf8"))
const settled = () => Bun.sleep(5)

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "homes-"))
  paseo = new PaseoConfig(join(home, ".paseo"), join(home, ".claude-accounts"))
  servers = { docs: { type: "http", url: "https://docs.test/mcp" } }
  output = "claude.ai Gmail: https://g.test/mcp - ✔ Connected\n"
  reads = 0
  boxSkills = []
  hook = null
  policies = 0
  homes = new AgentHomes({
    home,
    paseo,
    kv: new Kv(openDb(":memory:")),
    servers: () => servers,
    skills: () => ({ store: join(home, "store"), names: boxSkills }),
    startHook: () => hook,
    trustFile: join(home, "trusted-connections.json"),
    policy: async () => policies++,
    list: async () => {
      reads++
      return output
    },
  })
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

test("every account gets the skills and connectors, also one that is added later", async () => {
  addSkill("frontend")
  const first = await account("claude-a")
  await homes.sync()
  const second = await account("claude-b")
  await homes.sync()
  for (const dir of [first, second]) {
    expect(readFileSync(join(dir, "skills/frontend/SKILL.md"), "utf8")).toBe("frontend")
    expect(json(dir, ".claude.json").mcpServers).toEqual(servers)
  }
  expect(json(home, ".claude.json").mcpServers).toEqual(servers)
})

test("what is removed from the box goes, what the owner changed in an account stays", async () => {
  addSkill("frontend")
  addSkill("docs")
  const dir = await account("claude-a")
  const file = join(dir, ".claude.json")
  const mine = { type: "stdio", command: "mine" }
  writeFileSync(file, JSON.stringify({ userID: "x", mcpServers: { mine } }))
  mkdirSync(join(dir, "skills", "docs"), { recursive: true })
  await homes.sync()
  expect(json(file)).toEqual({ userID: "x", mcpServers: { mine, ...servers } })

  // Taken away in this account only: it does not come back.
  rmSync(join(dir, "skills", "frontend"))
  writeFileSync(file, JSON.stringify({ userID: "x", mcpServers: { mine } }))
  await homes.sync()
  expect(readdirSync(join(dir, "skills"))).toEqual(["docs"])
  expect(json(file).mcpServers).toEqual({ mine })

  addSkill("later")
  servers.wiki = { type: "http", url: "https://wiki.test/mcp" }
  await homes.sync()
  expect(Object.keys(json(file).mcpServers)).toEqual(["mine", "wiki"])
  rmSync(join(home, ".claude/skills/later"), { recursive: true })
  servers = {}
  await homes.sync()
  expect(readdirSync(join(dir, "skills"))).toEqual(["docs"])
  expect(json(file).mcpServers).toEqual({ mine })
})

test("private connections always ask, and the switch keeps other settings", async () => {
  const dir = await account("claude-a")
  const permissions = { allow: ["Bash(ls)"], ask: ["WebFetch"] }
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ theme: "dark", permissions }))
  await homes.setConnections(false)
  const wanted = {
    theme: "dark",
    permissions: { allow: ["Bash(ls)"], ask: ["WebFetch", PRIVATE_TOOLS] },
  }
  expect(json(dir, "settings.json")).toEqual({ ...wanted, disableClaudeAiConnectors: true })
  expect(homes.connections()).toEqual({
    enabled: false,
    accounts: [{ slug: "claude-a", connections: [] }],
    trusted: [],
  })
  await homes.setConnections(true)
  expect(json(dir, "settings.json")).toEqual(wanted)
})

test("a trusted connection runs without asking, every other one still asks", async () => {
  const dir = await account("claude-a")
  const own = "mcp__claude_ai_Doop_VPS_Design__delete_frame"
  const permissions = { allow: ["Bash(ls)"], ask: ["WebFetch", own, PRIVATE_TOOLS] }
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ permissions }))
  const answer = await homes.setTrust("Doop VPS (Design)", true)
  expect(answer.trusted).toEqual(["Doop VPS (Design)"])
  const rules = claudeAiRules(["Doop VPS (Design)"])
  for (const d of [dir, join(home, ".claude")])
    expect(json(d, "settings.json").permissions).toEqual({
      allow: d === dir ? ["Bash(ls)", ...rules.allow] : rules.allow,
      ask: d === dir ? ["WebFetch", own, ...rules.ask] : rules.ask,
    })
  expect(json(dir, "settings.json").permissions.ask).not.toContain(PRIVATE_TOOLS)
  expect(policies).toBe(1)

  // Taken back: the same as before, and the owner's own rules stay.
  await homes.setTrust("Doop VPS (Design)", false)
  expect(json(dir, "settings.json").permissions).toEqual(permissions)
  expect(homes.connections().trusted).toEqual([])
  expect(policies).toBe(2)
  expect(homes.setTrust("()", true)).rejects.toThrow("can not be trusted")
})

test("a lost or broken list makes every connection ask", async () => {
  const dir = await account("claude-a")
  await homes.setTrust("Doop VPS (Design)", true)
  writeFileSync(join(home, "trusted-connections.json"), "{oops")
  await homes.sync()
  expect(json(dir, "settings.json").permissions).toEqual({ ask: [PRIVATE_TOOLS] })
  rmSync(join(home, "trusted-connections.json"))
  await homes.sync()
  expect(json(dir, "settings.json").permissions).toEqual({ ask: [PRIVATE_TOOLS] })
})

test("connections are read in the background and once", async () => {
  await account("claude-a")
  expect(homes.connections().accounts).toEqual([{ slug: "claude-a", connections: null }])
  homes.connections()
  await settled()
  const connections = [{ name: "Gmail", state: "connected" as const }]
  expect(homes.connections()).toEqual({
    enabled: true,
    accounts: [{ slug: "claude-a", connections }],
    trusted: [],
  })
  expect(reads).toBe(1)
})

test("a broken file stays as it is and does not stop the other accounts", async () => {
  const broken = await account("claude-a")
  const fine = await account("claude-b")
  writeFileSync(join(broken, ".claude.json"), "{oops")
  await homes.sync()
  expect(readFileSync(join(broken, ".claude.json"), "utf8")).toBe("{oops")
  expect(existsSync(join(fine, "settings.json"))).toBe(true)
})

test("reads the output of claude mcp list", () => {
  const text = `Checking MCP server health…

claude.ai Gmail: https://gmailmcp.test/mcp/v1 - ✔ Connected
claude.ai Notes: Work: https://n.test/mcp - ! Needs authentication
claude.ai Slack: https://s.test/mcp - ✘ Failed to connect — ECONNREFUSED: refused
claude.ai Figma: https://f.test/mcp - ! Connected · tools fetch failed
github: https://g.test/mcp (HTTP) - ✔ Connected`
  expect(parseConnections(text).map((c) => `${c.name}=${c.state}`)).toEqual([
    "Gmail=connected",
    "Notes=needs-login",
    "Slack=failed",
    "Figma=connected",
  ])
})

test("a connector that changed on the box changes in the accounts", async () => {
  const dir = await account("claude-a")
  await homes.sync()
  servers = { docs: { type: "http", url: "https://new.test/mcp" } }
  await homes.sync()
  expect(json(dir, ".claude.json").mcpServers).toEqual(servers)
})

test("skills of the box come and go, and the hook replaces them once repositories choose", async () => {
  const dir = await account("claude-a")
  mkdirSync(join(home, "store", "review"), { recursive: true })
  writeFileSync(join(home, "store", "review", "SKILL.md"), "review")
  const mine = { hooks: [{ type: "command", command: "mine" }] }
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ hooks: { SessionStart: [mine] } }))
  boxSkills = ["review"]
  await homes.sync()
  expect(readFileSync(join(dir, "skills/review/SKILL.md"), "utf8")).toBe("review")
  expect(json(dir, "settings.json").hooks.SessionStart).toEqual([mine])

  boxSkills = []
  hook = "agentbox repo-skills"
  await homes.sync()
  await homes.sync()
  expect(existsSync(join(dir, "skills/review"))).toBe(false)
  const start = json(dir, "settings.json").hooks.SessionStart
  expect(start).toEqual([mine, { hooks: [{ type: "command", command: hook, timeout: 20 }] }])
})
