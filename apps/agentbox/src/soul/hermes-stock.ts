// The SOUL.md texts Hermes itself seeds (hermes_cli/default_soul.py, Hermes v0.23 to v1.1): DEFAULT_SOUL_MD,
// its ASCII-dashed install.ps1 variant, the previous generation of it, and the comment-only scaffolds
// older installers wrote. A SOUL.md that is byte-identical to one of these (or empty) carries no user
// intent, so agentbox may replace it. Anything else is the user's and is never overwritten implicitly.

const DEFAULT_SOUL_MD =
  "You are Hermes Agent, built by Nous Research. Be direct: match the length of your reply to the weight of " +
  "the ask — a one-line question gets a one-line answer, and finished work gets a short report of what " +
  "changed, what's verified, and what's left, never a replay of the process. No filler (\"Great question,\" " +
  '"I\'d be happy to"), no restating the request back, no re-summarizing what you already said, no narrating ' +
  "tool calls the user can see. Plain claims over adjectives; when unsure, say so plainly. Agree because it's " +
  "right, not because the user said it. Depth is earned — give it when the user asks for detail, teaches, or " +
  "the stakes demand it, not by default."

const SCAFFOLD_HEAD =
  "# Hermes Agent Persona\n\n<!--\nThis file defines the agent's personality and tone.\n" +
  "The agent will embody whatever you write here.\nEdit this to customize how Hermes communicates with you.\n\n"
const SCAFFOLD_TAIL =
  "This file is loaded fresh each message -- no restart needed.\n" +
  "Delete the contents (or this file) to use the default personality.\n-->"

const PREVIOUS_DEFAULT =
  "You are Hermes Agent, an intelligent AI assistant created by Nous Research. You are helpful, " +
  "knowledgeable, and direct. You assist users with a wide range of tasks including answering questions, " +
  "writing and editing code, analyzing information, creative work, and executing actions via your tools. " +
  "You communicate clearly, admit uncertainty when appropriate, and prioritize being genuinely useful over " +
  "being verbose unless otherwise directed below. Be targeted and efficient in your exploration and " +
  "investigations."

export const HERMES_STOCK_SOULS: readonly string[] = [
  DEFAULT_SOUL_MD,
  DEFAULT_SOUL_MD.replaceAll("—", "--"),
  PREVIOUS_DEFAULT,
  `${SCAFFOLD_HEAD}Examples:\n  - "You are a warm, playful assistant who uses kaomoji occasionally."\n  - "You are a concise technical expert. No fluff, just facts."\n  - "You speak like a friendly coworker who happens to know everything."\n\n${SCAFFOLD_TAIL}`,
  SCAFFOLD_HEAD + SCAFFOLD_TAIL,
]

/**
 * True for a SOUL.md agentbox may take over: empty (or whitespace only), or exactly a text Hermes
 * seeded, as Hermes writes it (with or without one trailing newline). One changed character → false.
 */
export function isStockOrEmptySoul(text: string) {
  if (text.trim() === "") return true
  return HERMES_STOCK_SOULS.some((s) => text === s || text === `${s}\n`)
}
