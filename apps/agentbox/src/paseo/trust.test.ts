import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  claudeAiRules,
  connectionKey,
  isOurRule,
  PRIVATE_TOOLS,
  readTrusted,
  renderPolicy,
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
/** Whether Claude Code asks before the tool runs; `ask` wins over `allow`. */
const asks = (rules: { ask: string[]; allow: string[] }, tool: string) =>
  rules.ask.some((r) => matches(r, tool)) || !rules.allow.some((r) => tool.startsWith(`${r}__`))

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
  // `agentbox up` wrote exactly this before; CI compares it.
  expect(renderPolicy([])).toBe(
    `${JSON.stringify({ permissions: { ask: [PRIVATE_TOOLS] } }, null, 2)}\n`,
  )
})

test("only the tools of trusted connections run without asking, also next to look-alikes", () => {
  const rules = claudeAiRules(["Doop VPS (Design)", "Notion"])
  expect(rules.allow).toEqual(["mcp__claude_ai_Doop_VPS_Design", "mcp__claude_ai_Notion"])
  for (const tool of [
    "mcp__claude_ai_Doop_VPS_Design__get_canvas",
    "mcp__claude_ai_Doop_VPS_Design__delete_frame",
    "mcp__claude_ai_Notion__notion-search",
  ])
    expect(asks(rules, tool), tool).toBe(false)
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
  ])
    expect(asks(rules, tool), tool).toBe(true)
})

test("any other name asks, whatever it is", () => {
  const rules = claudeAiRules(["Doop VPS (Design)"])
  const chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-"
  let seed = 7
  const random = () => {
    seed = (seed * 48271) % 2147483647
    return seed
  }
  for (let i = 0; i < 3000; i++) {
    // Mostly near the trusted name, where a gap would be.
    const base = i % 2 ? "Doop_VPS_Design__".slice(0, random() % 18) : ""
    let rest = ""
    for (let n = random() % 12; n > 0; n--) rest += chars[random() % chars.length]
    const tool = `mcp__claude_ai_${base}${rest}`
    const trusted = tool.startsWith("mcp__claude_ai_Doop_VPS_Design__")
    expect(asks(rules, tool), tool).toBe(!trusted)
  }
})

test("the switch's rules are told apart from the owner's own", () => {
  for (const rule of claudeAiRules(["Doop VPS (Design)"]).ask)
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
