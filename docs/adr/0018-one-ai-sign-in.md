# 0018 – One AI sign-in for Claude Code and Hermes

- Status: accepted
- Date: 2026-12-07
- Issue: #8

## Context

"Connect your AI" made the owner sign in to Claude twice with the same account: once with
`claude auth login` for the Claude Code agents Paseo runs, and once more with Hermes' own Anthropic
OAuth (`hermes auth add anthropic --type oauth`, a second paste-code flow), or else enter an API key.

Hermes v0.23.4 (pinned, upstream, unpatched) can borrow a Claude Code login:

- `agent/anthropic_credentials.py:345` `claude_code_credentials_path()` reads
  `$CLAUDE_CONFIG_DIR/.credentials.json` and falls back to `~/.claude/.credentials.json`;
  `read_claude_code_credentials()` (`:359`) is the only reader. It is on by default
  (`auth.adopt_external_logins`, `agent/credential_sources.py:32`).
- The credential pool seeds a `claude_code` entry from that file once `model.provider` is
  `anthropic` (`agent/credential_pool.py:2460`, `hermes_cli/auth.py:1344`).
- Refresh: `_refresh_oauth_token()` (`anthropic_credentials.py:473`) takes a file lock, adopts a
  token Claude Code already rotated instead of spending the single-use refresh token again, and
  writes the new pair back to the same file, keeping its scopes (`:543`).
- Hermes loads `$HERMES_HOME/.env` into its process environment at start
  (`hermes_cli/env_loader.py:818`); `CLAUDE_CONFIG_DIR` is not a launch-only key.
- Hermes tries manually added Anthropic credentials before seeded ones such as the borrowed login
  (`hermes_cli/auth_commands.py:492`).

agentbox keeps each Claude account in `~/.claude-accounts/<id>` (`CLAUDE_CONFIG_DIR` of the Paseo
provider, see `apps/agentbox/src/paseo/accounts.ts`); Hermes runs as the same user.

## Decision

- Hermes borrows the default Claude account's login. agentbox writes `CLAUDE_CONFIG_DIR=<account
  dir>` into Hermes' `.env` and restarts the gateway (`apps/agentbox/src/ai/service.ts`). No Hermes
  sign-in of its own; `ai.hermesLoginStart` is gone.
- After every sign-in, key or default account change, Hermes keeps the owner's model choice while it
  still works (following the default account), else takes the first source that works: the Claude
  subscription, then an API key. The owner can still pick a source and model in the "Hermes model"
  card.
- An Anthropic API key serves both: Paseo's Claude Code agents get `ANTHROPIC_API_KEY`, Hermes gets
  the key in its credential pool (label `agentbox`, key on stdin). The key sits in Hermes' pool only
  while Hermes runs on it, because Hermes would try it before the borrowed login.
- After each change the box checks in the background that Hermes answers; the UI shows "Checking".

## Consequences

One sign-in (or one key) finishes the first onboarding step. Hermes and Claude Code share one
OAuth token family: whoever refreshes first writes the new pair to the shared file, and Hermes adopts
a pair Claude Code rotated. A Claude Code process that still holds an old refresh token in memory
may need to re-read the file; this needs a check on a box with a real account (#4).

Named Hermes profiles running inside the gateway see the same environment. A profile run on its own
(`hermes -p <name>`) loads only its own `.env` and does not borrow the login.

Boxes upgraded from rc.5 keep Anthropic credentials they gave Hermes before (its own OAuth login, a
key added without the `agentbox` label). They stay in Hermes' pool and win over the borrowed login
until removed with `hermes auth remove anthropic <n>`.
