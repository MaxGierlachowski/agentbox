# The stack on a Mac

`scripts/bootstrap-mac.sh` sets up the agent part of agentbox on a Mac, for your own user, without a
VM, sudo or a box UI. It installs:

- Paseo with the paseo-mcp plugin
- Hermes with its gateway, which serves every profile
- hermes-paseo-bridge in every Hermes profile
- Hermes UI as a LaunchAgent

Every step checks first. On a Mac that already runs all of this, a run only reports `✓` lines.

```sh
git clone https://github.com/MaxGierlachowski/agentbox && cd agentbox
scripts/bootstrap-mac.sh --check      # report only; exit 1 if something is missing
scripts/bootstrap-mac.sh              # install what is missing (asks before installing a tool)
scripts/bootstrap-mac.sh --upgrade    # also move paseo-mcp and the bridge to the pinned versions
```

Once Hermes is installed, set it up once (`hermes setup`: model, accounts). Create any further
profiles (`hermes profile create work`) before the script runs, or run the script again afterwards: it
adds the bridge to new profiles.

## What it does, step by step

These are the commands it runs, so you can also do it by hand.

| Step | Check | Command when missing |
|---|---|---|
| Tools | `git`, `curl`, `node` ≥ 22, `npm` | `brew install node git` (by hand) |
| Paseo | `paseo` on `PATH` or `/Applications/Paseo.app` | the Paseo app, or `npm install -g @getpaseo/cli@$PASEO_VERSION` |
| Paseo daemon | `paseo daemon status` shows a pid | `paseo daemon start` (the app runs it itself) |
| paseo-mcp | `paseo plugin ls paseo-mcp` is `running` | `paseo plugin install https://github.com/MaxGierlachowski/paseo-mcp.git --ref $PASEO_MCP_REF` |
| Discovery | `~/.paseo/paseo-mcp.local.json` names a URL | written by paseo-mcp 0.8+ on its own |
| Hermes | `hermes` on `PATH` or `~/.local/bin/hermes` | `curl -fsSL https://hermes-agent.nousresearch.com/install.sh \| bash -s -- --branch $HERMES_REF` |
| Gateway | `hermes gateway status` says running | `hermes gateway install && hermes gateway start` |
| Bridge, per profile | `hermes -p <p> plugins list` shows it enabled | `hermes -p <p> plugins install MaxGierlachowski/hermes-paseo-bridge --ref <commit of $BRIDGE_REF> --enable` |
| Permission, per profile | `hermes -p <p> config get plugins.entries.hermes-paseo-bridge.allow_gateway_injection` is `true` | `hermes -p <p> config set plugins.entries.hermes-paseo-bridge.allow_gateway_injection true` |
| Hermes UI | a LaunchAgent that runs `hermes-ui.mjs`, or a checkout in `$HERMES_UI_DIR` | `git clone --branch $HERMES_UI_REF …`, `npm ci && npm run build`, `node server/scripts/launchd-plist.mjs > ~/Library/LaunchAgents/io.github.hermes-ui.plist`, `launchctl bootstrap gui/$(id -u) …` |
| Mails companion | `hermes plugins list` shows `hermes-ui-mail` enabled | copy `hermes-plugins/hermes-ui-mail` from the checkout to `~/.hermes/plugins/`, `hermes plugins enable hermes-ui-mail` |

There is nothing to configure between Paseo and Hermes. paseo-mcp writes a discovery file, mode 600,
with its loopback URL and a generated read-only token, and the bridge reads it. No token is copied,
and nothing goes into `.env`. The security model is described in the
[paseo-mcp README](https://github.com/MaxGierlachowski/paseo-mcp#local-discovery-no-token-to-copy).

## What it leaves to you

- **Which mailbox Hermes may read.** The Mails companion only uses MCP servers you allow. The script
  prints the command but does not run it:
  `hermes config set plugins.entries.hermes-ui-mail.mcp_allowlist '[<server>]'`.
- **Logins and secrets.** Model accounts (`hermes setup`, `claude login`), messaging platforms, and
  Hermes UI's `.env` (pairing and remote access, see the Hermes UI docs).
- **Your own data.** SOUL, skills, memories, crons and MCP servers of your profiles. The script does
  not touch them.

## Pins

The defaults sit at the top of the script. To override one, set it in the environment:
`PASEO_VERSION`, `PASEO_MCP_REF`, `HERMES_REF`, `BRIDGE_REF`, `HERMES_UI_REF`, `HERMES_UI_DIR`.

## Several profiles

Hermes runs one gateway for all profiles. The bridge is enabled in each profile, and each instance
takes the agents of its own profile's sessions. Agents of a one-shot chat (`hermes -p work chat -q …`,
started from another chat's `terminal` tool) report to that chat once the one-shot chat is over. See
the [bridge README](https://github.com/MaxGierlachowski/hermes-paseo-bridge#several-profiles).
