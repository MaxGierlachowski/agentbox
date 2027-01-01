import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  claudeAiRules,
  claudeAiSettings,
  connectionKey,
  connectionTrustHook,
  isOurRule,
  isTrustHook,
  MAX_TRUSTED,
  PRIVATE_TOOLS,
  readTrusted,
  renderPolicy,
  trustHook,
  writeTrusted,
} from "./trust"

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** Claude Code's rule match: case-sensitive, "*" stands for any text. */
const matches = (rule: string, tool: string) =>
  new RegExp(`^${rule.split("*").map(escapeRegex).join(".*")}$`).test(tool)
const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
/**
 * What Claude Code does with a tool call in auto mode: an `ask` rule wins, then the hook's answer,
 * then an `allow` rule. What none of them decides goes to auto mode's check ("classifier"), which
 * must never happen to a claude.ai connection.
 */
const decide = (trusted: string[], tool: string, list = trusted) => {
  const { permissions, hooks } = claudeAiSettings(trusted)
  const rules = { ask: [] as string[], allow: [] as string[], ...permissions }
  if (rules.ask.some((r) => matches(r, tool))) return "ask"
  const matcher = hooks?.PreToolUse[0]?.matcher
  const hook = matcher !== undefined && new RegExp(`^${matcher}$`).test(tool)
  const answer = hook ? connectionTrustHook(JSON.stringify({ tool_name: tool }), list) : null
  if (answer) return JSON.parse(answer).hookSpecificOutput.permissionDecision as "ask" | "allow"
  return rules.allow.some((r) => tool.startsWith(`${r}__`)) ? "allow" : "classifier"
}

/** 19 invented names of the length real ones have, and the 200 the list holds at most. */
const NAMES_19 = [
  "Acme Tickets (Support Desk)",
  "Birchwood Notes",
  "Cobalt Calendar (Team)",
  "Driftwood Files (Storage)",
  "Ember Mail (Work)",
  "Fjord Analytics (Product)",
  "Granite Billing & Invoices",
  "Harbor CRM (Sales)",
  "Iris Design (Canvas)",
  "Juniper Tasks (Projects)",
  "Kestrel Deploy (Hosting)",
  "Lumen Docs (Wiki)",
  "Maple Chat (Messaging)",
  "Nimbus Domains and Mailboxes",
  "Orchid Forms (Surveys)",
  "Pebble Travel (Trips)",
  "Quartz Finance (Household Budget)",
  "Raven Search (Research)",
  "Sable Automation (Workflows)",
]
const NAMES_200 = Array.from({ length: MAX_TRUSTED }, (_, i) =>
  `Connection ${i} of the owner (${"Long Name ".repeat(4).trim()})`.slice(0, 54),
)

test("the key is the part of the tool names Claude Code gives a claude.ai connection", () => {
  expect(connectionKey("Doop VPS (Design)")).toBe("Doop_VPS_Design")
  expect(connectionKey("Carrot Tracker (Spending Tracker)")).toBe("Carrot_Tracker_Spending_Tracker")
  expect(connectionKey("LiteLLM (LLM Proxy & MCPs)")).toBe("LiteLLM_LLM_Proxy_MCPs")
  expect(connectionKey("Gmail")).toBe("Gmail")
  expect(connectionKey("my-app__v2")).toBe("my-app_v2")
  // No rule of Claude Code would reach these, so they can not be trusted.
  expect(connectionKey("()")).toBeNull()
  expect(connectionKey("x".repeat(60))).toBeNull()
})

test("without trusted connections every claude.ai tool asks, as before", () => {
  expect(claudeAiRules([])).toEqual({ ask: [PRIVATE_TOOLS], allow: [] })
  expect(claudeAiRules(["()"])).toEqual({ ask: [PRIVATE_TOOLS], allow: [] })
  expect(claudeAiSettings([])).toEqual({ permissions: { ask: [PRIVATE_TOOLS] } })
  // `agentbox up` wrote exactly this before; CI compares it.
  expect(renderPolicy([])).toBe(
    `${JSON.stringify({ permissions: { ask: [PRIVATE_TOOLS] } }, null, 2)}\n`,
  )
})

// Auto mode's check on the server gets every permission rule. Claude Code 2.1.358 refuses it
// locally from about 13,600 rules of 40 characters (8,900 of 80); the rules of earlier versions
// were 26,650 for NAMES_19. Ours stay one per trusted connection, far below (ADR 0032).
test("many trusted connections keep the rules small", () => {
  for (const names of [NAMES_19, NAMES_200]) {
    const { ask, allow } = claudeAiRules(names)
    expect(ask).toEqual([])
    expect(allow).toHaveLength(names.length)
    expect(new Set(allow).size).toBe(names.length)
    expect(renderPolicy(names).length).toBeLessThan(names.length * 80 + 1000)
  }
  expect(renderPolicy(NAMES_200).length).toBeLessThan(20_000)
})

test("only the tools of trusted connections run without asking, also next to look-alikes", () => {
  const trusted = ["Doop VPS (Design)", "Notion"]
  expect(claudeAiRules(trusted).allow).toEqual([
    "mcp__claude_ai_Doop_VPS_Design",
    "mcp__claude_ai_Notion",
  ])
  for (const tool of [
    "mcp__claude_ai_Doop_VPS_Design__get_canvas",
    "mcp__claude_ai_Doop_VPS_Design__delete_frame",
    "mcp__claude_ai_Notion__notion-search",
  ])
    expect(decide(trusted, tool), tool).toBe("allow")
  for (const tool of [
    "mcp__claude_ai_Gmail__send_message",
    "mcp__claude_ai_Doop_VPS_Design_2__get_canvas",
    "mcp__claude_ai_Doop_VPS_Designer__x",
    "mcp__claude_ai_Doop__x",
    "mcp__claude_ai_doop_VPS_Design__x",
    "mcp__claude_ai_Notion2__x",
    "mcp__claude_ai_Notio__x",
    "mcp__claude_ai__recent_chats",
    "mcp__claude_ai_-__x",
    "mcp__claude_ai_Doop_VPS_Design",
  ])
    expect(decide(trusted, tool), tool).toBe("ask")
  // Not a claude.ai connection: the hook has no say.
  expect(connectionTrustHook(JSON.stringify({ tool_name: "Bash" }), trusted)).toBeNull()
})

test("any other name asks, whatever it is, also with 19 and 200 trusted", () => {
  const chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-"
  let seed = 7
  const random = () => {
    seed = (seed * 48271) % 2147483647
    return seed
  }
  for (const names of [["Doop VPS (Design)"], NAMES_19, NAMES_200]) {
    const keys = names.map((n) => `${connectionKey(n)}__`)
    for (let i = 0; i < 3000; i++) {
      // Mostly near a trusted name, where a gap would be.
      const key = keys[random() % keys.length] ?? ""
      const base = i % 2 ? key.slice(0, random() % (key.length + 1)) : ""
      let rest = ""
      for (let n = random() % 12; n > 0; n--) rest += chars[random() % chars.length]
      const tool = `mcp__claude_ai_${base}${rest}`
      const trusted = keys.some((k) => tool.startsWith(`mcp__claude_ai_${k}`))
      expect(decide(names, tool), tool).toBe(trusted ? "allow" : "ask")
    }
  }
})

test("a lost or broken list, input or hook never lets a call through unasked", () => {
  const trusted = ["Doop VPS (Design)"]
  const tool = "mcp__claude_ai_Doop_VPS_Design__get_canvas"
  // The hook reads the list for every call: gone, it asks for the trusted one too.
  expect(decide(trusted, tool, [])).toBe("ask")
  expect(() => connectionTrustHook("{oops", trusted)).toThrow()
  expect(() => connectionTrustHook("{}", trusted)).toThrow()
  // Claude Code blocks only on exit code 2, and lets the call run when a hook takes too long.
  const { matcher, hooks } = trustHook("/opt/agentbox")
  expect(matcher).toBe("mcp__claude_ai_.*")
  expect(hooks).toEqual([
    {
      type: "command",
      command:
        "timeout -k 2 10 env AGENTBOX_LOG_LEVEL=silent /opt/agentbox connection-trust || exit 2",
      timeout: 60,
    },
  ])
  expect(isTrustHook({ hooks })).toBe(true)
  expect(isTrustHook({ hooks: [{ command: "/usr/local/bin/agentbox repo-skills" }] })).toBe(false)
})

test("the switch's rules are told apart from the owner's own, also those of earlier versions", () => {
  // Earlier versions wrote the complement of the trusted names.
  for (const rule of [
    "mcp__claude_ai_G*",
    "mcp__claude_ai_Doo_*",
    "mcp__claude_ai_Doop_VPS_Design_-*",
  ])
    expect(isOurRule("ask", rule)).toBe(true)
  expect(isOurRule("ask", PRIVATE_TOOLS)).toBe(true)
  expect(isOurRule("allow", "mcp__claude_ai_Doop_VPS_Design")).toBe(true)
  expect(isOurRule("ask", "mcp__claude_ai_Doop__*")).toBe(true)
  expect(isOurRule("ask", "mcp__claude_ai_Doop_VPS_Design__delete_frame")).toBe(false)
  expect(isOurRule("ask", "mcp__claude_ai_Doop_VPS_Design__delete_*")).toBe(false)
  expect(isOurRule("allow", "mcp__claude_ai_Gmail__search_threads")).toBe(false)
  expect(isOurRule("ask", "WebFetch")).toBe(false)
})

test("the list is read back, and a broken or missing one trusts nothing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "trust-"))
  dirs.push(dir)
  const file = join(dir, "trusted.json")
  expect(readTrusted(file)).toEqual([])
  await writeTrusted(file, ["Notion", "Doop VPS (Design)", "Notion"])
  expect(readTrusted(file)).toEqual(["Doop VPS (Design)", "Notion"])
  writeFileSync(file, "{oops")
  expect(readTrusted(file)).toEqual([])
  writeFileSync(file, JSON.stringify({ names: "Gmail" }))
  expect(readTrusted(file)).toEqual([])
})
