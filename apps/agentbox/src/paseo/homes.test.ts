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
import { claudeAiSettings, trustHook } from "./trust"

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
  const ownHook = { matcher: "Bash", hooks: [{ type: "command", command: "/home/me/check.sh" }] }
  writeFileSync(
    join(dir, "settings.json"),
    JSON.stringify({ permissions, hooks: { PreToolUse: [ownHook] } }),
  )
  const answer = await homes.setTrust("Doop VPS (Design)", true)
  expect(answer.trusted).toEqual(["Doop VPS (Design)"])
  const { permissions: rules } = claudeAiSettings(["Doop VPS (Design)"])
  // The owner's `ask` for one tool stays and still wins over the hook's `allow`.
  expect(json(dir, "settings.json")).toEqual({
    permissions: { allow: ["Bash(ls)", ...(rules.allow ?? [])], ask: ["WebFetch", own] },
    hooks: { PreToolUse: [ownHook, trustHook()] },
  })
  expect(json(home, ".claude", "settings.json")).toEqual(claudeAiSettings(["Doop VPS (Design)"]))
  expect(policies).toBe(1)

  // Taken back: the same as before, and the owner's own rules stay.
  await homes.setTrust("Doop VPS (Design)", false)
  expect(json(dir, "settings.json")).toEqual({ permissions, hooks: { PreToolUse: [ownHook] } })
  expect(json(home, ".claude", "settings.json")).toEqual({ permissions: { ask: [PRIVATE_TOOLS] } })
  expect(homes.connections().trusted).toEqual([])
  expect(policies).toBe(2)
  expect(homes.setTrust("()", true)).rejects.toThrow("can not be trusted")
})

test("at most 200 connections are trusted, with a message instead of a broken list", async () => {
  await account("claude-a")
  const names = Array.from({ length: 200 }, (_, i) => `Connection ${i}`)
  writeFileSync(join(home, "trusted-connections.json"), JSON.stringify({ names }))
  expect(homes.setTrust("One more", true)).rejects.toThrow("At most 200 connections")
  expect(homes.connections().trusted).toHaveLength(200)
  // Taking one back and trusting another still works.
  await homes.setTrust("Connection 0", false)
  expect((await homes.setTrust("One more", true)).trusted).toHaveLength(200)
})

test("an update removes the many rules of earlier versions and keeps the owner's own", async () => {
  const dir = await account("claude-a")
  // What an earlier version wrote for a trusted "Doop VPS (Design)": the complement of its name.
  const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-"
  const free = "Doop_VPS_Design__"
  const old: string[] = []
  for (let i = 0; i < free.length; i++)
    for (const c of alphabet) if (c !== free[i]) old.push(`mcp__claude_ai_${free.slice(0, i)}${c}*`)
  expect(old.length).toBeGreaterThan(1000)
  const own = ["WebFetch", "mcp__claude_ai_Doop_VPS_Design__delete_frame"]
  const settings = (ask: string[]) => ({
    theme: "dark",
    permissions: {
      allow: ["Bash(ls)", "mcp__claude_ai_Doop_VPS_Design"],
      ask,
      deny: ["Read(.env)"],
    },
  })
  writeFileSync(join(dir, "settings.json"), JSON.stringify(settings([...own, ...old])))
  writeFileSync(
    join(home, "trusted-connections.json"),
    JSON.stringify({ names: ["Doop VPS (Design)"] }),
  )
  await homes.sync()
  expect(json(dir, "settings.json")).toEqual({
    ...settings(own),
    hooks: { PreToolUse: [trustHook()] },
  })
  // Nothing trusted any more: the single rule of before, and no hook.
  rmSync(join(home, "trusted-connections.json"))
  writeFileSync(join(dir, "settings.json"), JSON.stringify(settings([...own, ...old])))
  await homes.sync()
  const before = settings([...own, PRIVATE_TOOLS])
  expect(json(dir, "settings.json")).toEqual({
    ...before,
    permissions: { ...before.permissions, allow: ["Bash(ls)"] },
  })
})

test("a lost or broken list makes every connection ask", async () => {
  const dir = await account("claude-a")
  await homes.setTrust("Doop VPS (Design)", true)
  writeFileSync(join(home, "trusted-connections.json"), "{oops")
  await homes.sync()
  expect(json(dir, "settings.json")).toEqual({ permissions: { ask: [PRIVATE_TOOLS] } })
  rmSync(join(home, "trusted-connections.json"))
  await homes.sync()
  expect(json(dir, "settings.json")).toEqual({ permissions: { ask: [PRIVATE_TOOLS] } })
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
