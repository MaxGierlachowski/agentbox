import { existsSync, readFileSync } from "node:fs"
import { writeFileAtomic } from "@workspace/infra/fs"
import { z } from "zod"

/** How Claude Code's names for the tools of the owner's claude.ai connections begin. */
export const CLAUDE_AI = "mcp__claude_ai_"
/** Every tool of every claude.ai connection, also of ones added later. */
export const PRIVATE_TOOLS = `${CLAUDE_AI}*`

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
 * Permission rules for the claude.ai connections: without trusted ones every use asks. With some,
 * `allow` lets them run in auto mode and the hook (`trustHook`) asks for every other name, also
 * ones added later. Not the rules alone: an `ask` rule wins over any `allow` and over hooks, and
 * their complement without character classes takes about 63 rules per character of a trusted name,
 * more than auto mode's check on the server accepts (ADR 0032).
 */
export function claudeAiRules(trusted: readonly string[], prefix = CLAUDE_AI) {
  const keys = [...new Set(trusted.map(connectionKey))].filter((k): k is string => k !== null)
  if (!keys.length) return { ask: [`${prefix}*`], allow: [] as string[] }
  return { ask: [] as string[], allow: keys.sort().map((key) => `${prefix}${key}`) }
}

/** Part of our hook's command, to tell it apart from the owner's own hooks. */
const HOOK = " connection-trust"

/**
 * The hook that asks before every use of a claude.ai connection the owner does not trust. When a
 * hook fails or takes too long, Claude Code goes on without its answer; only exit code 2 blocks the
 * call. So `timeout` ends ours well before Claude Code's own limit, and any failure, also a missing
 * program, turns into 2. An answer with other output before it counts as none either, so the log
 * (stdout) stays silent.
 */
export function trustHook(bin = "/usr/local/bin/agentbox", prefix = CLAUDE_AI) {
  const command = `timeout -k 2 10 env AGENTBOX_LOG_LEVEL=silent ${bin}${HOOK} || exit 2`
  return { matcher: `${prefix}.*`, hooks: [{ type: "command", command, timeout: 60 }] }
}

export const isTrustHook = (entry: { hooks?: { command?: string }[] }) =>
  entry.hooks?.some((h) => h.command?.includes(`${HOOK} || exit 2`)) === true

/** Settings of Claude Code for the claude.ai connections; `ask` stays empty with trusted ones. */
export function claudeAiSettings(
  trusted: readonly string[],
  bin?: string,
  prefix = CLAUDE_AI,
): {
  permissions: { ask?: string[]; allow?: string[] }
  hooks?: { PreToolUse: ReturnType<typeof trustHook>[] }
} {
  const { ask, allow } = claudeAiRules(trusted, prefix)
  return allow.length
    ? { permissions: { allow }, hooks: { PreToolUse: [trustHook(bin, prefix)] } }
    : { permissions: { ask } }
}

/**
 * `agentbox connection-trust`, Claude Code's PreToolUse hook: lets the tools of trusted claude.ai
 * connections run and asks for all others. An `ask` the owner wrote for a tool still wins over
 * this `allow`. Input that is not a hook's throws, which blocks the call.
 */
export function connectionTrustHook(input: string, trusted: readonly string[], prefix = CLAUDE_AI) {
  const tool: unknown = JSON.parse(input).tool_name
  if (typeof tool !== "string") throw new Error("no tool_name in the hook's input")
  if (!tool.startsWith(prefix)) return null
  const keys = trusted.map(connectionKey).filter((k): k is string => k !== null)
  const ok = keys.some((key) => tool.startsWith(`${prefix}${key}__`))
  const reason = "The owner has not trusted this claude.ai connection for the coding agents."
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: ok ? "allow" : "ask",
      ...(ok ? {} : { permissionDecisionReason: reason }),
    },
  })
}

/**
 * Rules the switch sets: an `ask` on a beginning of a name ("*" at the end, "__" at most right
 * before it; also the many that earlier versions wrote) and an `allow` on a whole connection. An
 * `ask` the owner wrote for tools stays and wins.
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
  return `${JSON.stringify(claudeAiSettings(trusted), null, 2)}\n`
}

/** As many as the app lists; each is one `allow` rule of at most 69 characters. */
export const MAX_TRUSTED = 200
const TrustFile = z.object({ names: z.array(z.string().min(1).max(200)).max(MAX_TRUSTED) })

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
