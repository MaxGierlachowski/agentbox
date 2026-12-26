---
name: agentbox-onboard
description: Set up or re-run the setup of this Agentbox by chatting instead of using the setup wizard. Use when the user wants to (re)configure the box, says "set up my box", "set up this box with the template", "onboard me", "change my role/toolkit", or a fresh box has no toolkit yet. Picks a role bundle, installs skills/MCP servers/CLIs, connects accounts and repos, and drafts agents, all through the local agentbox API.
license: MIT
compatibility: Runs on an Agentbox host. Needs the `agentbox` CLI on PATH.
metadata:
  author: agentbox
  version: "1.0"
---

# Agentbox onboarding (conversational)

The same steps as the onboarding wizard in the config UI, done in chat. Every change goes
through the local API; never edit config files, systemd units or the config of Ace or the coding agents by hand.

## Calling the API

```bash
agentbox api <procedure> --json '<json input>'
```

The command prints JSON. A non-zero exit code means the call failed; show the error message to
the user in one sentence and stop that step. Procedures without input take `--json '{}'`.

## Ground rules

- Ask one question at a time and keep it short. Offer sensible defaults.
- **Never ask the user to paste a password, token, API key or client secret into chat.** Secrets
  are entered only in the config UI (page "Apps and services"), which stores them encrypted.
- Install the suggested toolkit without asking: everything can be removed again. Ask only before
  something that costs money or needs an account.
- Say "connector", not "MCP server", and "Ace", never the names of the parts behind it.
- The user can stop at any point; everything can be re-run later.

## Steps

1. **Where are we?** Call `onboarding.get` and `system.info`. Skip steps that are already done
   and tell the user what is already set up (roles, installed items, accounts, repos, agents).

2. **Who is the user?** Ask which roles fit (several allowed): developer, manager, founder-ops,
   data, devops, support, designer-marketer, custom. Ask for one sentence about their work, and
   their timezone and language if `onboarding.get` does not have them.

3. **Pick the toolkit.** Get the merged role bundles with
   `catalog.suggest {"roles": ["<role>", …], "about": "<their sentence>"}`. It returns the
   preselected `selection` (skills, MCP servers, CLIs; the `base` bundle is always included),
   the first task, and in `items` also the optional ones (`reason` starts with "Optional"): leave
   those unticked unless the user's sentence asks for them. Use the user's sentence to suggest at
   most a few extra items
   (`catalog.search {"q": "..."}`); only suggest ids that the catalog returns.
   Present the result as three short lists (skills, MCP servers, CLIs) with one line each, and
   mark items that need an account or key.

4. **Install.** Say in one line what you install, then call `toolkit.apply {"add": [ids], "remove": []}`. It
   returns a run id. Poll `runs.get {"id": "<run id>"}` every 10 seconds until the run is
   finished. One item that fails does not stop the others: report what was not installed and
   offer to try those again. A second apply joins the active run.

5. **Connect accounts.** For `gh` and `glab`, use the `agentbox-auth-cli` skill. For MCP servers
   that need OAuth or an API key, send the user to the config UI page "Apps and services", which
   shows one card per item. Wait until they say they are done, then check with `system.doctor`.

6. **Repos.** If the user works with GitHub or GitLab, sign in with `agentbox-auth-cli`, then run
   the `agentbox-repo-setup` skill for the repos they pick.

7. **Agents.** Offer one to three agent profiles that fit the roles (for example a reviewer for
   developers, an inbox assistant for managers). Create the ones the user accepts with the
   `agentbox-make-agent` skill.

8. **Browser logins and phone.** Tell the user that the shared browser is in the config UI under
   "Browser", where they can log in to the sites their tools need. Offer phone pairing: call
   `devices.pairStart` and show the pairing link or code it returns.

9. **First task.** Suggest the bundle's `first_task` and its three alternatives, and ask which
   one to start with.

## With a template

The message names a template, kinds of work, instructions, extra assistants, routines and a first task. Do not run the steps above:

1. Show in three lines what will change and ask for one yes.
2. `onboarding.get`, then `catalog.suggest` with the kinds of work as `roles`. Install what is missing
   from its `selection` (step 4). Remove nothing.
3. Save the instructions: read `soul.get`, put them into the section `# Your purpose` of `markdown`
   (add the section at the end when there is none, keep what the user wrote there), and send the whole
   text back with `soul.save {"markdown": "…"}`. They apply from the next chat on.
4. `onboarding.save` with the old and new `roles` together and the new `firstTask`.
5. Extra assistants, if the message names some: create them with the `agentbox-make-agent` skill.
6. Routines, if the message names some: schedule each with `hermes cron create`, in the time zone of
   the message. Skip one whose name exists already.
7. Report what was added in two or three lines and offer the first task.

## Done when

`onboarding.get` reports the steps the user chose as complete, `system.doctor` shows no failures
for the installed items, and the user has a first task running.
