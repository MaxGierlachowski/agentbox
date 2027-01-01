# 0032 – Trusted connections are checked by a hook, not by thousands of rules

- Status: proposed
- Date: 2027-01-01
- Amends: 0030 (how untrusted connections are made to ask)

## Context

ADR 0030 made every untrusted claude.ai connection ask by writing the complement of the trusted names as
`ask` rules: about 63 per character of a name. An owner who trusted 19 connections got about 21,000 rules
(843 KB) in the accounts' `settings.json`, `~/.claude` and the managed file. From then on auto mode ran no
shell command. The agent's answer: "Auto mode is unavailable … The check runs on the server, and this
session's permission rules and auto mode settings are too large to send to it." Reads still ran.

What Claude Code 2.1.358 does, checked with the installed binary through Paseo's vendored Agent SDK
(`canUseTool`, `permissionMode: "auto"`, sources user/project/local, Paseo's own SDK hooks), against a fake
Messages API, stdio stand-ins and an isolated `CLAUDE_CONFIG_DIR`:

- Auto mode's check runs on the server and always gets every permission rule. Claude Code decides
  locally, before sending anything, that they are too large: with `ask` rules of 40 characters from
  about 13,660 rules, with rules of 80 characters from about 8,940 (bisected to ±50). The rules 0030 wrote
  for 19 invented names of real length (the test's `NAMES_19`) were 26,650 (1 MB) and gave word for
  word the message above; Read still ran.
- The complement cannot be made small with rules: they only know `*` and no character classes, so every
  position of a trusted name needs one rule per other character.
- A PreToolUse hook that answers `ask` makes Paseo ask (`canUseTool`), also in auto mode. Its `allow`
  lets a tool run in auto mode without asking, but does not lift an `ask` rule of the owner.
- The hook also runs for the tool calls of subagents (its input has their `agent_id`).
- A hook that exits with anything but 0 or 2, or runs past its `timeout`, counts as no answer: the call
  goes on to auto mode's check. Only exit code 2 blocks it. An answer with other output before it
  is ignored in the same way.

## Decision

- Nothing trusted: the rules stay exactly as before (`ask: ["mcp__claude_ai_*"]`, no hook).
- Something trusted: `allow: ["mcp__claude_ai_<key>"]` per trusted connection (at most 200, one rule of
  at most 69 characters each) and one PreToolUse hook on `mcp__claude_ai_.*`:
  `timeout -k 2 10 env AGENTBOX_LOG_LEVEL=silent /usr/local/bin/agentbox connection-trust || exit 2`
  with Claude Code's `timeout: 60`. It reads the list on every call and answers `allow` for the tools of
  a trusted `<key>__` and `ask` for every other name. Same files as in 0030, written the same way.
- Failing closed: a missing or broken list trusts nothing (it asks). A crash, a missing program or
  input that is not a hook's becomes exit 2 (blocked); `timeout` ends the hook after 10 s, long before
  Claude Code's 60 s, and that too becomes 2. The log is silenced so that nothing comes before the answer.
  As long as one settings source still has `mcp__claude_ai_*`, everything asks (that rule wins).
- The route refuses a 201st trusted name with a message; before, the list would have become unreadable.
- An update brings existing boxes along: `isOurRule` also knows the many rules of 0030, so the accounts'
  files lose them when the service starts (`toolkit.share` → `AgentHomes.sync`), and `agentbox up`
  renders the managed file anew. The owner's own rules and hooks stay.
- `ownerOnly` stays `mcp__claude_ai_*`.

Options that were weighed:

- Coarser complement rules: safe only as deep as the names go, so not bounded; cut short, the names
  below the cut would go to auto mode's check.
- Answering in `canUseTool` (Paseo, paseo-mcp) under the single `ask` rule: Paseo publishes
  `permission_requested` before anything can answer, so every trusted call would show a question. It
  would need a change in Paseo.
- A PermissionRequest hook under the single `ask` rule: races `canUseTool` in the same way (0030).
- The PreToolUse hook: small and bounded, reaches running sessions at once, fails closed as above.

## Consequences

- One more process per call of a claude.ai connection while something is trusted (about 0.2 s).
- The rule that Claude Code gives no `allow` rules to a local server named like a claude.ai connector
  kept the stand-ins on another prefix (`cx_`), as in 0030. The hook answers `allow` as well, so the
  trusted ones do not hang on the `allow` rules alone. Not tried with a real claude.ai connector.
- What the server's check does with rules near the limit, and the limit itself, is not known beyond the
  local refusal; ours stay below 20 KB also with 200 trusted connections.
- The weaker boundary of 0030 stays: the agents run as the user who owns the list and the settings.
  Here that also means `disableAllHooks` in an account's `settings.json` would switch the check off
  (whether it reaches the hook in the managed file was not tried).
