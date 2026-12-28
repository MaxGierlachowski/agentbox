---
name: agentbox-add-tool
description: Find and install (or remove) a skill, MCP server or CLI on this Agentbox from the catalog. Use when the user asks to "add Sentry", "install the GitHub MCP", "I need kubectl", "remove Notion", or a task needs a tool that is not installed yet.
license: MIT
compatibility: Runs on an Agentbox host. Needs the `agentbox` CLI on PATH.
metadata:
  author: agentbox
  version: "1.2"
---

# Add or remove a tool

Tools are installed only through the agentbox API, which pins versions, stores secrets
encrypted and registers the tool with Ace and the coding agents. Never run `npm install -g`,
`hermes mcp add`, `apt install` or edit `config.yaml` yourself for this.

Call the API with `agentbox api <procedure> --json '<json input>'`; it prints JSON and exits
non-zero on errors.

## Add

1. **Search.** `catalog.search {"q": "<what the user asked for>"}`. Narrow with
   `"kind": "skill" | "mcp" | "cli"` if the user named a kind. If nothing fits, say so and stop;
   do not invent ids or install from elsewhere.
2. **Pick.** If several items match, show up to five as one line each: name, kind, and whether it
   needs an account. You can install only what Agentbox has checked: items whose `source` holds
   `mcp-registry`, `skills-sh` or `git` come from public directories, and anybody can publish
   there. The box refuses them from you. Tell the user the name, say that Agentbox has not checked
   it, and send them to **Settings → Apps and services** (a skill: **Settings → Skills**), where
   they can look at it and confirm it themselves. The same goes for a server they run on their own:
   it is added there with "Own connection". A command line program that is not in the catalog is
   added by the user under **Settings → Skills → Programs**. Do not look for a way round this.
3. **Show the diff.** `catalog.get {"id": "<id>"}` and tell the user, before installing:
   - what runs: the command and package version, or the hosted URL;
   - what it needs: `requires` (other items that will be installed too), `auth.type`, and the
     names of `env` values (never their values);
   - `notes`, if any (account requirements, caveats).
4. **Install** after a clear yes: `toolkit.apply {"add": ["<id>", ...], "remove": []}`. Include
   the ids in `requires` that are not installed yet. The call returns a run id; poll
   `runs.get {"id": "<run id>"}` every 10 seconds until it finishes, then report the result. On
   failure, show the first error line and suggest the `agentbox-doctor` skill.
5. **Connect.** Depending on `auth.type`:
   - `none`: nothing to do.
   - `device` (command line programs): use the `agentbox-auth-cli` skill.
   - `derived`: make sure the item named in `auth.from` is installed and signed in.
   - `api_key` or `oauth`: tell the user to open **Settings → Apps and services** in the app and
     press **Connect** there. **Never ask for keys, tokens or client secrets in chat**, and never
     give the user a terminal command for this.
6. **Verify.** For a connector, `toolkit.check {"id": "<id>"}` asks the service. Say "connected"
   only when `state` is `connected`; with `login` or `key` the user still has to press **Connect**.
   For anything else, call `system.doctor` and report its line. New connectors are available in the
   next chat with Ace.

## Remove

Confirm with the user, then `toolkit.apply {"add": [], "remove": ["<id>"]}` and follow the run
as above. Mention items that other installed items still require.
