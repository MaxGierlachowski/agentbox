import { existsSync, readFileSync } from "node:fs"
import { writeFileAtomic } from "@workspace/infra/fs"
import { z } from "zod"

/** How Claude Code's names for the tools of the owner's claude.ai connections begin. */
export const CLAUDE_AI = "mcp__claude_ai_"
/** Every tool of every claude.ai connection, also of ones added later. */
export const PRIVATE_TOOLS = `${CLAUDE_AI}*`

/** The Anthropic API only takes tool names made of these characters. */
const ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-"
/** Claude Code gives no rules to a connection whose `claude_ai_<key>` is longer. */
const MAX_KEY = 64

/**
 * Claude Code's part of the tool names for a claude.ai connection, as in
 * "Doop VPS (Design)" → `mcp__claude_ai_Doop_VPS_Design__<tool>`: other characters than letters,
 * digits and "-" become one "_". null: none of its rules would apply, so it can not be trusted.
 */
export function connectionKey(name: string): string | null {
  const key = name.replace(/[^A-Za-z0-9-]+/g, "_").replace(/^_+|_+$/g, "")
  return /[A-Za-z0-9-]/.test(key) && `claude_ai_${key}`.length <= MAX_KEY ? key : null
}

/**
 * Permission rules for the claude.ai connections. In Claude Code an `ask` rule wins over any
 * `allow` and over hooks, so the trusted ones can not be excepted from `mcp__claude_ai_*`. Instead
 * `ask` holds every beginning of a name that leaves all trusted ones (one rule per character that
 * differs), so whatever else is or comes there asks, and `allow` lets the trusted ones run in auto
 * mode. The rules are a pure function of the names: when the list is gone, all of them ask.
 */
export function claudeAiRules(trusted: readonly string[], prefix = CLAUDE_AI) {
  const keys = [...new Set(trusted.map(connectionKey))].filter((k): k is string => k !== null)
  if (!keys.length) return { ask: [`${prefix}*`], allow: [] as string[] }
  // A key never holds "__", so neither prefix contains another.
  const free = keys.sort().map((key) => `${key}__`)
  const ask: string[] = []
  const walk = (start: string) => {
    for (const c of ALPHABET) {
      const next = start + c
      if (free.includes(next)) continue
      if (free.some((p) => p.startsWith(next))) walk(next)
      else ask.push(`${prefix}${next}*`)
    }
  }
  walk("")
  return { ask, allow: keys.map((key) => `${prefix}${key}`) }
}

/**
 * Rules the switch sets: an `ask` on a beginning of a name ("*" at the end, "__" at most right
 * before it) and an `allow` on a whole connection. An `ask` the owner wrote for tools stays and wins.
 */
export function isOurRule(kind: "ask" | "allow", rule: string, prefix = CLAUDE_AI) {
  if (!rule.startsWith(prefix)) return false
  const rest = rule.slice(prefix.length)
  if (kind === "allow") return /^[A-Za-z0-9-]+(_[A-Za-z0-9-]+)*$/.test(rest)
  const start = rest.endsWith("*") ? rest.slice(0, -1) : null
  return (
    start !== null && /^[A-Za-z0-9_-]*$/.test(start) && !start.replace(/__$/, "").includes("__")
  )
}

/** The box's rules for every Claude Code on it (`/etc/claude-code/managed-settings.d`). */
export function renderPolicy(trusted: readonly string[]) {
  const { ask, allow } = claudeAiRules(trusted)
  const permissions = allow.length ? { ask, allow } : { ask }
  return `${JSON.stringify({ permissions }, null, 2)}\n`
}

const TrustFile = z.object({ names: z.array(z.string().min(1).max(200)).max(200) })

/** Names of the connections the coding agents use without asking. A missing or broken file: none. */
export function readTrusted(file: string): string[] {
  try {
    if (!existsSync(file)) return []
    return TrustFile.parse(JSON.parse(readFileSync(file, "utf8"))).names
  } catch {
    return []
  }
}

export async function writeTrusted(file: string, names: readonly string[]) {
  const sorted = [...new Set(names)].sort()
  await writeFileAtomic(file, `${JSON.stringify({ names: sorted }, null, 2)}\n`, 0o600)
}
