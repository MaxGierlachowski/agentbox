Release candidate 9 of agentbox v1: your own agentbox on one Ubuntu 24.04 VM. One install for
self-hosting and for the hosted offer that is being built.

Changes since rc.8:
- **A much shorter setup:** three steps instead of nine. Connect your AI with one key, tell Ace in one sentence what
  you do, start the first task. Tools install in the background, and everything else (GitHub, phone, extra assistants,
  website logins) can wait.
- **One field for every key:** Agentbox recognises Anthropic, OpenAI and OpenRouter keys, tests them right away and
  shows the current models of the provider.
- **Signing in opens the page in a new tab**, no copying of addresses.
- **Ace everywhere:** your assistant is called Ace in every text. Commands, paths and settings keep their names.
- **New tools no longer interrupt Ace:** it restarts for them once it has nothing to do. Failed tools say why and can be
  tried again one by one.
- **Agentbox 0.23.0:** a chat started while Ace restarts waits instead of failing.
- **Security:** Ace cannot install Docker by itself (it gives full control of the box), and addresses with a token
  inside are refused when you clone a repository.
- **For Agentbox Cloud:** build progress, two or more boxes per account, one click for another box with the saved card, a
  new card pays an open invoice, and a cancellation can be undone.

Changes since rc.7:
- **Agentbox 0.22.0:** every mail has its own chat with Ace, details open at the side, as a pop-over or full
  screen, Ace archives finished chats himself, and his data sources work without asking (their trust is in
  Settings → Ace). On a box, devices are still managed in Agentbox Setup. The store apps can send usage data, only
  after the user agrees.
- **Cloud boxes** accept the Agentbox Cloud edge (issue 23): requests through it count only with a signed
  identity of the box's owner.
- **paseo-mcp 0.9.1:** Ace can list, create and archive Paseo workspaces, so several agents share one task.
- **paseo-multi-account 1.1.2:** loads on Paseo 0.19 and newer. Paseo on the box stays at 0.19.1.
- **Agentbox 0.20.0 (formerly Agentbox UI):** the app is called Agentbox everywhere a user sees its name, and
  its support chat goes to the shared Chatwoot at `support.hosting.home.mxgi.io` (the old host is gone). 0.20 brings
  the Agentbox box as the app icon, a desktop app that updates itself, and swipe to rate Ace's posts. Also in
  0.18 and 0.19: Settings → Agents (profiles, default models, SOUL), Settings → Paseo, an Artifacts tab with the
  files chats delivered, Ace's answered posts archive themselves, and Ace can ask the user one question per run.
  The component id on the box stays `hermes-ui`, the package `agentbox-ui`.
- **Agentbox UI 0.17.4:** Ace puts a card whose task is verified done on Done when only an optional follow-up
  is left, and asks about that step in the same post; declining it keeps the card in Done.

Upgrade an existing box:

```sh
curl -fsSL https://maxgierlachowski.github.io/agentbox/install.sh | sudo AGENTBOX_UP=1 sh
```

New box: the same command, then open the printed `https://<lan-ip>:8443/setup/#otp=…` link, enter the
one-time code, and follow the onboarding. Step by step: `docs/vm-test.md`.
