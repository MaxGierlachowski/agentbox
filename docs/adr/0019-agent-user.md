# 0019 – Agents run as their own user

- Status: accepted
- Date: 2026-12-07

## Context

Until now Hermes, Paseo, the coding agents, Hermes UI and Chrome ran as `agentbox`, the same uid as
the config server. Any agent (or a prompt injection in one) could read the SQLite database, the age
identity and secret store, the CLI token and agentbox's edge proxy secret, and so take over the
owner's account (#9). On a cloud box it could also read instance credentials from the metadata
service. This blocks a hosted launch.

Sharing files through groups or ACLs does not work: Hermes chmods its home to 0700 and its files to
0600, and the coding agents' CLIs write 0600 credentials.

## Decision

Three users:

| User | Runs | Owns |
| --- | --- | --- |
| `agentbox` (uid 10001, home `/var/lib/agentbox`) | config server | `state/` (DB), `secrets/` (age), `cache/`, `/run/agentbox` (CLI token); group of `/etc/agentbox` (0750) |
| `agentbox-agent` (system, home `/home/agentbox`) | Hermes, Hermes UI, Paseo and its agents, Chrome, KasmVNC | `/home/agentbox` (HERMES_HOME, PASEO_HOME, `work/`, gh/glab/Claude credentials), `/var/lib/agentbox/{chrome-profile,hermes-ui}` |
| `agentbox-edge` | Caddy, iroh gateway | `/var/lib/agentbox/{caddy,iroh}` |

- `agentbox-agent` is not in the `agentbox` group. `/var/lib/agentbox` is 0711 (traversable, not
  listable); the server's directories are 0700.
- The config server works in the agent's home only through `sudo -u agentbox-agent`
  (`/etc/sudoers.d/agentbox`: `agentbox ALL=(agentbox-agent) NOPASSWD: ALL`, no PAM session, umask
  0077). `apps/agentbox/src/agent.ts` wraps every command and file access there; environment values
  are passed by name (`--preserve-env=`), never in argv. In development and tests it is a no-op.
- Sign-ins run as the agent too: the config server drives `claude auth login`, `gh`/`glab` in a PTY
  through the same sudo path, so `/home/agentbox/.claude-accounts/<id>/.credentials.json` and the
  git CLIs' credentials are written by, and belong to, `agentbox-agent`. Hermes (ADR 0018:
  `CLAUDE_CONFIG_DIR` in its `.env`) and the Paseo agents read and refresh them as that same user;
  the server only checks that they exist and edits `.env` through `agentFs`.
- Agents call `agentbox api` with a scoped token: the server writes a fresh random token to
  `~/.config/agentbox/agent.token` (0600, agent-owned) at every start. Requests with it resolve to
  `via: "agent"`, and the router allows only `AGENT_PROCEDURES` (`packages/contract`): setup, catalog,
  toolkit, SOUL, repos, profiles, browser, runs. Device pairing, OTPs, the password, AI keys and CLI
  tokens stay with the owner. The token is accepted only on direct requests to 127.0.0.1:7777, never
  through Caddy. `scripts/catalog-validate.ts` rejects skills that call anything else.
- Hermes UI runs as the agent, so it gets its own edge secret (`AGENTBOX_HERMES_UI_SECRET`, sent by
  Caddy only on `/hermes/*`) instead of agentbox's proxy secret.
- `firewall.sh` rejects 169.254.169.254 and fd00:ec2::254 for the agent uid (fail-closed, like the
  other rules).
- Upgrade: `base.sh` notices a home not owned by `agentbox-agent`, stops the old units and the
  processes of `agentbox`, moves `agentbox`'s home to `/var/lib/agentbox`, and hands each tree to its
  owner (`find … -exec chown`, only what differs). The same runs after a reinstall over kept data.
- `agentbox uninstall` (#15) removes units, sudoers rule, Caddy config, binaries and the three users;
  `--purge` also the data.

A unix socket with peer-uid checks was the alternative for the API. The token keeps the existing HTTP
client and middleware and is just as narrow; the router decides by procedure either way.

## Consequences

An agent can no longer read the owner's secrets or impersonate the owner. It keeps what it needs to
work: its AI and git credentials, the browser profile, CDP on 127.0.0.1. Remaining gaps, accepted
for now:

- Members of the `docker` group (the Docker CLI bundle adds the agent user) are root-equivalent.
- Hermes UI's edge secret is readable to agents; it only unlocks Hermes UI, which is theirs anyway.
- The iroh gateway's admin API on 127.0.0.1:8090 is reachable from the agent uid.
- Loopback services stay reachable from the agent uid (that is how Hermes, Paseo and the bridge
  talk); the config server authenticates every request.

Every server feature that touches the agent's home must go through `agentFs`/`agentExec`; plain `fs`
calls there fail with EACCES in production but pass in development. The VM job
(`e2e/vm/isolation.sh`) catches regressions.
