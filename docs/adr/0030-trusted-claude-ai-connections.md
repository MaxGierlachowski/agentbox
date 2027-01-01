# 0030 – Trusted claude.ai connections

- Status: proposed
- Date: 2026-12-31
- Amends: the permission rules in `v1-interfaces.md` ("What the coding agents get")
- Amended by 0032 (2027-01-01): the complement rules grew past what auto mode's check accepts (19
  trusted names: about 21,000 rules, no shell command ran). Untrusted names now ask through a PreToolUse
  hook that fails closed; the rules are one `allow` per trusted connection.

## Context

The coding agents run in Claude Code's `auto` mode with the claude.ai connections of the owner's
account. Every use of one asks (`permissions.ask: ["mcp__claude_ai_*"]`, in the root-owned managed file
and in each account's `settings.json`), and Ace may not answer (`ownerOnly` in paseo-mcp). For a
connection the owner uses all day with the agents (first case: Doop VPS (Design),
`mcp__claude_ai_Doop_VPS_Design__*`) the questions are in the way.

What Claude Code 2.1.358 does, checked with the vendored binary through the Agent SDK the way Paseo
starts it (`canUseTool`, `permissionMode: "auto"`, setting sources user/project/local), against a fake
Messages API and local stdio MCP servers:

- An `ask` rule wins over `allow` from any source; a PreToolUse hook's `allow` does not lift it either.
- A PermissionRequest hook's `allow` does run the tool, but under the SDK it races `canUseTool`: Paseo
  publishes `permission_requested` first and withdraws it some 30 ms later, so every call would show
  up as a question (and reach Ace's bridge and push notifications) for a moment.
- Rules match case-sensitively and `*` stands for any text anywhere in the rule; `[...]` is no class.
- A changed `settings.json` counts for a running session within seconds, both ways.
- A local server whose name starts like a claude.ai connector's gets no `allow` rules ("this server's
  name starts like a claude.ai connector's"). So the stand-ins used another prefix (`cx_`); the same
  rules on `mcp__claude_ai_` are what the real connectors see. That part was not tried with a real
  claude.ai connector.

## Decision

- The owner trusts single connections by name in the app (`ai/setConnectionTrust`, owner only, in
  `NOT_FOR_ACE`). Nothing is trusted by default. The list is
  `/var/lib/agentbox/state/trusted-connections.json`; missing or unreadable means nothing is trusted.
- Without trusted connections the rules stay exactly as before. With some, `mcp__claude_ai_*` is
  replaced by the complement of the trusted names: one `ask` rule for each beginning of a name that
  differs from all `<key>__` in one character (`mcp__claude_ai_G*`, `mcp__claude_ai_Doo_*`,
  `mcp__claude_ai_Doop_VPS_Design_-*`, …), plus `allow: ["mcp__claude_ai_<key>"]`. Tool names can only
  hold `[A-Za-z0-9_-]` (the Anthropic API refuses others), so every name that does not start with a
  trusted `<key>__` matches one `ask`: other connections, ones added later and look-alikes
  (`Doop_VPS_Design_2`, `Doop`) keep asking. About 63 rules per character of a trusted name.
- `<key>` is the name with every run of characters other than letters, digits and `-` turned into one
  `_` ("Doop VPS (Design)" → `Doop_VPS_Design`). A wrong guess here only makes the connection keep
  asking; it can not open another one.
- The service writes the rules into every account's `settings.json` (and `~/.claude`), then asks root
  to render the managed file from the list (`agentbox host apply claude-rules`, no input). `agentbox up`
  renders it too, so updated boxes are brought along. Taking trust back is complete with the accounts'
  files; giving it needs both, so a failure on the way keeps asking.
- `ownerOnly` stays `mcp__claude_ai_*`: trusted connections ask nobody, all others ask the owner only.
- Running agents follow within seconds; no restart is needed.
- Not a hook: a hook that crashes or is slow would either fail open (PreToolUse with per-name asks) or
  flash a question (PermissionRequest), and the rules can be checked by reading two files.

## Consequences

- A trusted connection runs without a question also when an agent changes or deletes something there.
  The switch says so.
- The boundary against the agents is the same as before, and weaker than it looks: the agents run as the
  box's user, who owns the list file, the accounts' `settings.json` and agentbox's database, and may run
  `sudo agentbox host apply claude-rules`. An agent that sets out to could trust a connection by writing
  the list (root then copies it) or loosen its own `settings.json`. The managed file only keeps the rules
  from being lifted while the list is untouched. What keeps agents from it is Claude Code's auto mode
  classifier and the agents' instructions, not file permissions. There is no API or tool path for it:
  the route refuses Ace's CLI token and every role but the owner.
- Trust goes by name for all accounts. Two connections with the same name get different tool names
  from Claude Code; only the one that keeps the plain name is trusted.
- `/permissions` in Claude Code lists the many `ask` rules.
