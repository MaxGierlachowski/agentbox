Release candidate 8 of agentbox v1: your own agentbox on one Ubuntu 24.04 VM. One install for
self-hosting and for the hosted offer that is being built.

Changes since rc.7:
- **Agentbox 0.22.0:** every mail has its own chat with Hermes, details open at the side, as a pop-over or full
  screen, Ace archives finished chats himself, and his data sources work without asking (their trust is in
  Settings → Ace). On a box, devices are still managed in Agentbox Setup. The store apps can send usage data, only
  after the user agrees.
- **Cloud boxes** accept the Agentbox Cloud edge (issue 23): requests through it count only with a signed
  identity of the box's owner.
- **paseo-mcp 0.9.1:** Hermes can list, create and archive Paseo workspaces, so several agents share one task.
- **paseo-multi-account 1.1.2:** loads on Paseo 0.19 and newer. Paseo on the box stays at 0.19.1.
- **Agentbox 0.20.0 (formerly Agentbox UI):** the app is called Agentbox everywhere a user sees its name, and
  its support chat goes to the shared Chatwoot at `support.hosting.home.mxgi.io` (the old host is gone). 0.20 brings
  the Agentbox box as the app icon, a desktop app that updates itself, and swipe to rate Ace's posts. Also in
  0.18 and 0.19: Settings → Agents (profiles, default models, SOUL), Settings → Paseo, an Artifacts tab with the
  files chats delivered, Ace's answered posts archive themselves, and Ace can ask the user one question per run.
  The component id on the box stays `hermes-ui`, the package `agentbox-ui`.
- **Agentbox UI 0.17.4:** Ace puts a card whose task is verified done on Done when only an optional follow-up
  is left, and asks about that step in the same post; declining it keeps the card in Done.

Changes since rc.6:
- **Update the box from Agentbox UI:** Settings → About shows the box's agentbox version and, when a newer
  release is out, "Jetzt updaten". It reruns the installer of that release on the box (`agentbox up`). From
  this release on, no command on the box is needed for updates.
- **Agentbox UI 0.17.3:** the system bot is called Ace everywhere, old chats included, and no longer pauses
  with `profile_mismatch` after the rename; the app warns when the backend is older than the app; live
  dictation on the Mac falls back to Hermes when macOS Dictation is off.

Changes since rc.5:
- **Linux only:** the Mac bootstrap is gone (ADR 0013). The darwin builds stay as the laptop client for
  `agentbox connect`.
- **Current companions on the box:** Paseo 0.19.1, Hermes v0.23.4 (its commit is checked at install),
  paseo-mcp 0.8.1, paseo-multi-account 1.1.1, hermes-paseo-bridge 0.3.3, Agentbox UI 0.17.3. Before, the box
  shipped paseo-mcp 0.5.0-rc.1, the bridge 0.1.0, Paseo 0.17.3 and Hermes UI 0.4.0.
- **Hermes UI is now Agentbox UI:** the daily workspace (board, chat, inbox, phone and desktop apps) is
  called Agentbox UI, its repository is [agentbox-ui](https://github.com/MaxGierlachowski/agentbox-ui)
  and its web app moved to `maxgierlachowski.github.io/agentbox-ui/app` (pairing links use the new
  path). The box's own console (set up and extend the box, its overview) is called Agentbox Setup.
  On the box nothing moves: the unit, env file and data dir keep their `hermes-ui` names, the board
  and inbox stay, `/hermes/` stays (docs/HANDOFF.md, legacy identifiers). Scripts get
  `AGENTBOX_UI_NOTIFY_TOKEN` / `_URL` in `$HERMES_HOME/.env`; the `HERMES_UI_NOTIFY_*` lines stay.
- **Setup with Hermes:** after you connect your AI, Hermes walks you through the rest in a chat. It asks
  what you do, picks your toolkit and opens each setup screen (toolkit, accounts, repos, agents,
  browser, install) right in the conversation. Passwords and keys still go only into those screens.
  The step by step forms are one click away (ADR 0017). Hermes' API server now runs on loopback
  (127.0.0.1:8642) for this.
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
- **For contributors:** `bun run verify` checks everything that needs no VM (docs/agent-verify.md);
  `infra/` holds the OpenTofu code for the hosted offer (docs/plan/cloud.md).

Upgrade an existing box:

```sh
curl -fsSL https://maxgierlachowski.github.io/agentbox/install.sh | sudo AGENTBOX_UP=1 sh
```

New box: the same command, then open the printed `https://<lan-ip>:8443/setup/#otp=…` link, enter the
one-time code, and follow the onboarding. Step by step: `docs/vm-test.md`.
