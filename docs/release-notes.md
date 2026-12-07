Release candidate 6 of agentbox v1: your own agent box on one Ubuntu 24.04 VM. One install for
self-hosting and for the hosted offer that is being built.

Changes since rc.5:
- **Linux only:** the Mac bootstrap is gone (ADR 0013). The darwin builds stay as the laptop client for
  `agentbox connect`.
- **Current companions on the box:** Paseo 0.19.1, Hermes v0.23.4 (its commit is checked at install),
  paseo-mcp 0.8.1, paseo-multi-account 1.1.1, hermes-paseo-bridge 0.3.3, hermes-ui 0.4.0. Before, the box
  shipped paseo-mcp 0.5.0-rc.1, the bridge 0.1.0 and Paseo 0.17.3.
- **Setup with Hermes:** after you connect your AI, Hermes walks you through the rest in a chat. It asks
  what you do, picks your toolkit and opens each setup screen (toolkit, accounts, repos, agents,
  browser, install) right in the conversation. Passwords and keys still go only into those screens.
  The step by step forms are one click away (ADR 0017). Hermes' API server now runs on loopback
  (127.0.0.1:8642) for this.
- **One AI sign-in:** sign in to Claude once, or paste one Anthropic API key, and both your coding
  agents and Hermes use it. Hermes borrows the Claude Code login of your default account instead of a
  second sign-in of its own (ADR 0018, #8).
- **Every Hermes profile can delegate:** profiles you create in the onboarding get the Paseo connector
  and their own bridge, so agents they start report back to them. `agentbox up` adds both to existing
  profiles.
- **Onboarding:** the last step installs your toolkit by itself and asks before handing off while
  something is still pending (#33). The install log survives a page reload (#14). Language and timezone
  come from your browser. Every console page shows an error with Retry instead of loading forever.
  Plainer words: services by what they do, "Connectors" instead of MCP servers.
- **Security:** the firewall rule that guards the iroh listener is inserted first and the service fails
  if it cannot be set; rate limits count the real client; secrets spanning several lines are redacted
  in run logs; secret and state writes are flushed to disk; runs cut off by a restart show as failed.
- **Agents run as their own user (#9, ADR 0019):** Hermes, Paseo and its agents, Hermes UI and the
  browser run as `agentbox-agent`. They can no longer read agentbox's database, secret store, CLI token
  or `/etc/agentbox`, and the cloud metadata address is blocked for them. Agents call `agentbox api`
  with their own token, which cannot pair devices, issue codes or change the password. Upgrading moves
  the files to the new user; the agents restart once.
- **Nightly backups (#17, ADR 0023):** the box backs itself up every night, encrypted with age, and
  keeps 7 daily and 4 weekly backups in `/var/lib/agentbox/backups` (root only): database, secrets,
  config, Hermes and Paseo state, sign-ins, repos, Hermes UI data and the browser profile, without
  caches. `sudo agentbox backup --now` makes one now, `sudo agentbox restore <file>` puts one back.
  Add your own age key under `[backup] recipients` in `/etc/agentbox/config.toml` to restore on another
  machine. Settings and `agentbox doctor` show the last backup. Backups stay on the box for now.
- **`agentbox uninstall` (#15):** removes services, users, Caddy config and binaries and keeps your
  data for a reinstall; `--purge` deletes it too.
- **Signed releases (#5, ADR 0020):** every release from the first signed one on carries
  `SHA256SUMS.minisig`; the installer checks this minisign signature (with openssl, nothing extra to
  install) before it trusts any checksum, and refuses a release signed for another version. Check one
  by hand with `minisign -Vm SHA256SUMS -P <key>`.
- **`agentbox update` (#16, ADR 0021):** installs the newest signed release (or `--version X`)
  with the new version's own `agentbox up`, then checks that every service runs the new version. If
  not within three minutes, it puts the previous binary and a copy of the database back and runs
  `up` again. `agentbox update --auto on` does this every night (on by default for hosted boxes);
  `--check` only looks. Updates need a signed release, so they start with the first one.
- **Memory limits and swap (ADR 0022):** every service has a memory ceiling sized for an 8 GB box
  (Paseo and its agents at most half the RAM, Hermes and Chrome a quarter each, …), so one runaway
  agent or tab no longer takes the whole box down. A machine without swap gets a swap file (half the
  RAM, at most 4 GB) if the disk has room.
- **Image bake (ADR 0022):** `agentbox up --bake` installs everything without making any identity and
  scrubs the machine for a snapshot; each server made from it makes its own on the first `up`.
- **For contributors:** `bun run verify` checks everything that needs no VM (docs/agent-verify.md);
  `infra/` holds the OpenTofu code for the hosted offer (docs/plan/cloud.md).

Upgrade an existing box:

```sh
curl -fsSL https://maxgierlachowski.github.io/agentbox/install.sh | sudo AGENTBOX_UP=1 sh
```

New box: the same command, then open the printed `https://<lan-ip>:8443/setup/#otp=…` link, enter the
one-time code, and follow the onboarding. Step by step: `docs/vm-test.md`.
