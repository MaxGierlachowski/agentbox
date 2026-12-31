import { existsSync, readFileSync } from "node:fs"
import { mkdir } from "node:fs/promises"
import { dirname } from "node:path"
import { writeFileAtomic } from "@workspace/infra/fs"
import { type Config, paths } from "../config"
import { readTrusted, renderPolicy } from "../paseo/trust"

/** Rules of Claude Code that belong to root, so no agent can lift them in this file. */
export const CLAUDE_POLICY = "/etc/claude-code/managed-settings.d/50-agentbox.json"

/**
 * Writes the box's rules for the claude.ai connections from the owner's list (as root: `agentbox
 * up` and `agentbox host apply claude-rules`). Takes no input, so whoever may run it can only
 * repeat what the list says. Atomic: a half-written file would not count for Claude Code.
 */
export async function writeClaudePolicy(config: Config, file = CLAUDE_POLICY) {
  const next = renderPolicy(readTrusted(paths(config).trustedConnections))
  if (existsSync(file) && readFileSync(file, "utf8") === next) return false
  await mkdir(dirname(file), { recursive: true })
  await writeFileAtomic(file, next, 0o644)
  return true
}
