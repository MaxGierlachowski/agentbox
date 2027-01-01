Release candidate 25 of agentbox v1: your own agentbox on one Ubuntu 24.04 VM. One install for
self-hosting and for the hosted offer that is being built.

Changes since rc.24:
- **The box's browser with fingers:** the browser page (`/browser/`) can be zoomed and moved with fingers on a phone, a
  button opens the on-screen keyboard, and text can be pasted. Known limits: emoji arrive broken, and there is no right
  click by touch. Not tried on a real phone yet.
- **Agentbox 0.41.0:** more air and larger type on a phone, tool calls grouped in one card with their status (running,
  done, failed; the box tells it), and the box's browser inside the phone app (full screen) and the desktop app (a
  window of its own). Not tried on a real phone or Mac yet.

Changes since rc.23:
- **Any command line program of your own:** the owner can add a program from npm, PyPI, a download, a GitHub release or
  the vendor's install line, set up its sign in, settings and secrets in the app, and answer its terminal there. A
  program runs with all rights of the box's user, which is also Ace and the coding agents; an install script cannot be
  pinned to a version (`docs/adr/0031-any-program-of-the-owner.md`).
- **Many trusted connections:** letting the coding agents use many private connections without asking no longer stops
  them from running commands. Earlier versions wrote thousands of permission rules, more than Claude Code's auto mode
  accepts. Now one small rule per trusted connection and a check before each call do it; every other connection still
  asks, and a failing check blocks the call. At most 200 can be trusted. The update removes the old rules
  (`docs/adr/0032-trusted-connections-by-hook.md`).
- **Agentbox 0.40.0** with the screens for it, and a Proton Pass plugin for agents (experimental, off until the owner
  switches it on; not tried with a real Proton account).

Changes since rc.22:
- **Private connections without asking:** in the app under Skills & MCPs → MCP servers the owner can let the coding agents
  use one claude.ai connection without asking first, also to change or delete something there. Every other connection,
  and any added later, still asks. Only the owner can switch it; it counts at once, also for agents already running.
  Agents run as the same user as the box, so this is a setting for the owner, not a wall against the agents
  (`docs/adr/0030-trusted-claude-ai-connections.md`).
- **Agentbox 0.39.0** with the switch.

Changes since rc.21:
- **Two models for Ace:** one for your chats and one for his work in the background, set in the app under Settings → Ace.
  The box no longer overwrites either of them.
- **Assistants keep their model:** changing Ace's model no longer changes theirs. Set each one in Settings → Agents.
- **Agentbox 0.38.0:** type `/` in a chat for skills and commands, cards from Paseo workspaces, and the data sources of
  Ace fit on a phone.

Changes since rc.20:
- **Connected boxes:** Settings → Connected boxes connects your Agentbox with somebody else's by a link, and both sides
  compare six digits. You ask each other questions; what comes in stands in the inbox, Ace suggests an answer and a person
  approves it. The other box sees only what was sent. Only the owner and admins connect boxes, and Ace does not answer alone.
- **Agentbox 0.37.0** with the app's side of it.
- **From rc.19 or earlier:** read the notes below too, they change who may do what.

Changes since rc.19:
- **Several people on one box:** Settings → Team invites them by link, QR code or mail. Four roles and your own ones decide
  what each person may see and do, also limited to projects. Cards, chats and approvals show who did what. On a hosted box
  the people of the Cloud team are there by themselves.
- **Sign in with mail and password** in the browser and in the apps, at home and away. Paired devices keep working and ask
  once whose they are. A self-hosted box can use an own domain, or the new sign-in service
  (`ghcr.io/maxgierlachowski/agentbox-signin`, `docs/sign-in-service.md`) when it cannot be reached from outside.
- **Existing people of a Cloud team become members.** They go on working with Ace but no longer change settings; admins stay
  admins. The owner can change this for each person.
- **Know this about roles:** whoever may give tasks to Ace or an agent can reach almost everything on the box through them.
  Only viewers are strictly limited.
- **Faster from afar:** answers are compressed, and hosted boxes use a relay of ours in Europe. Self-hosted boxes keep the
  public one and can enter their own (`docs/own-relay.md`).
- **The Paseo app on your phone** can be paired, off until the owner switches it on. While it is on, any agent can print the
  pairing code, and a paired phone controls all agents, terminals and files.
- **Agentbox 0.36.0:** smooth dictation on Mac and iPhone, attachments work on the iPhone and in the Mac app, the limits of
  your subscriptions, and the text size of chats for each device.
- **Do not go back** to an earlier version once several people use the box: it takes every paired device for the owner.
- **Update the apps too.** An app from before 0.36.0 keeps its connection but cannot open an invitation.

Changes since rc.18:
- **App and box update together:** pressing Update in the app updates your Agentbox too, as soon as nothing works on it,
  and the app shows how far it is. From rc.18 it takes one more tap, from this version on it goes by itself.
- **Agentbox 0.35.0** with the app's side of it.

Changes since rc.17:
- **Several repositories in one project:** say in the setup which ones belong together. Up to four are fetched at the
  same time.
- **Programs without a terminal:** install command line programs such as Infisical, Vercel or Supabase and sign in to
  them in the app. Any other program from npm needs your yes.
- **Apps that fit your work:** every role gets a card with suggestions, and Figma connects for the coding agents.
- **Box browser** without black bars, its screen follows your window.
- **One model for Ace,** in his chats and in the background.
- **Hosted boxes** update themselves at night from the start. Existing and self-hosted ones stay as they are.
- **Agentbox 0.34.0:** a calmer setup with one message per repository, Ace picks the fitting project himself, and the
  message field on the iPhone stays above the keyboard.

Changes since rc.16:
- **Find and connect apps in one place:** one search for apps and skills, in the setup and in the settings. What Agentbox
  checked comes first, anything else needs your yes. An app counts as connected only after it has answered.
- **Skills for each repository:** choose what your coding agents know in which repository. Nothing is written into it.
- **Gmail, Calendar and Drive** connect with one sign in where the hosted offer has it. Before anything changes there,
  Agentbox asks you.
- **A calmer setup:** nothing waits, repositories arrive one by one while you go on, and routines run on the weekdays you
  pick. The new tour ends in your first task.
- **Agentbox 0.33.0:** Ace suggests apps and skills in the first two weeks, usage works with current list prices, and you
  see the private connections of your claude.ai account and can switch them off.

Changes since rc.15:
- **Coding agents know your box:** they get the skills and connectors you chose and work in a project without asking at
  every step. Private connections of your claude.ai account always ask you first.
- **Every assistant answers:** each one uses the model and sign in of Ace unless you give it its own, also those made
  before you connected an AI. Names and descriptions are readable.
- **Agentbox 0.32.0:** new projects show up at once and with their full name, current models such as Claude Opus 5.6 are in
  every list, and the coding agents are switched on from the start.
- **Box browser:** a click lands where you point at every window size, pasting works without a question, and only the
  browser itself is shown.
- **No interruptions:** updates of Ubuntu no longer restart Ace or a coding agent while they work. What needs a restart
  gets it at night.
- **New versions inside:** Hermes 1.1.1, Claude Code 2.1.358 and paseo-mcp 0.10.0.

Changes since rc.14:
- **Set up your box with Ace:** after the introduction Ace goes through the setup with you in a chat: your AI account, what
  you do, code or apps, skills, routines and your phone. Every step can wait and becomes a card in New with its own page.
- **Everything in one place:** AI, code, apps, skills, browser, rules, data, health and devices of the box are now in the
  settings of the app. The old console is gone, only claiming a box, signing in and a repair page are left. Old addresses
  lead to the right place in the app.
- **Agentbox 0.31.0:** new settings with an overview, several accounts on one device, and Ace's sphere wherever you wait
  for him.
- **GitHub:** Ace can also push changes to workflow files. Already signed in? Sign out of GitHub and in again under
  Settings, Code.
- **Safer sign in:** this release contains security fixes, we recommend the update.
- **For Agentbox Cloud:** a hosted box links to its boxes, access, billing and account.

Changes since rc.13:
- **Agentbox 0.29.0:** Settings → Memory shows what Ace remembers about you and lets you correct it. Settings →
  Automations pauses, runs and deletes what works on a schedule. A switch under Settings → About installs new
  versions at night. The app also works better with a screen reader.
- **Ace knows these settings** and tells you where to find them.
- **Safer to move:** a download lists files it could not read, and one assistant that cannot be created no longer stops
  the rest from coming back.
- **Automatic updates** try again when one could not start.
- **Coding agents start faster:** paseo-mcp 0.9.2 and paseo-multi-account 1.1.3 come as one bundled file per side.
- **For Agentbox Cloud:** a box counts as ready only once you can open it. The panel says when a box stops answering and
  restarts it. Leaving a team never hits the one another tab switched to.

Changes since rc.12:
- **Bring your work back:** Settings takes a download from this or another Agentbox, for example after moving from the
  hosted offer to your own server. Files, chats and assistants return, accounts are connected again.
- **The download is complete now:** the chats, projects and tasks of extra assistants were missing.
- **Big files get through from afar:** uploads through the hosted panel or a paired device stopped at 32 MB.
- **Ace knows your timezone:** on a server that runs in UTC, "every day at 8" came at the wrong hour. Ace and all
  assistants now use the timezone of your setup, also on boxes that exist already.
- **Updates take full effect right away:** until now some new functions only worked after the box restarted.
- **Agentbox 0.27.0:** starts faster, above all on a phone, and shows in a team who wrote a message. Ace knows it as well.

Changes since rc.11:
- **Agentbox 0.26.0:** Settings → Usage shows this month's cost, and you can set an amount at which you get a notice.
  Settings opened by a link or after a reload load reliably.
- **No silent failures without an AI:** when the setup was skipped, the app says that Ace has no AI yet and opens the setup.
- **Ace knows Agentbox:** ask how to pair a phone, what the AI costs, how to go back to a backup or how to cancel. Updates
  now bring new and improved box skills to boxes that are already set up.
- **Download your work:** Settings has one archive with your files, all chats and what makes your assistants. Keys stay on the box.
- **More stable under load:** a box gets 4 GB of swap when it has none, so a big build does not kill Ace or the browser.
- **Faster first start:** the coding agents load their plugins while they start.
- **Save a box as a template** now takes its routines along.

Changes since rc.10:
- **Ideas for a new chat:** the start page suggests tasks that fit your work, so nobody starts in front of an empty field.
- **Usage:** Settings → Usage shows what your assistant cost in the last 7 or 30 days and what for.
- **The setup names the template** a hosted box was ordered with.
- **For Agentbox Cloud:** a box is ready after about two minutes, admins choose who uses which box and see who did what,
  and the panel says when a box can be updated. Phones and computers somebody paired are disconnected when they leave the team.

Changes since rc.9:
- **Faster:** Ace, the tools and the coding agents install side by side, and settings are written directly. A server
  prepared with `agentbox prepare-image` only has to configure itself.
- **Templates:** a hosted box can be ordered with a job (finance, software, marketing, support, assistant, research or
  your own). Tools, working rules, extra assistants, routines and a first task are then in place. Settings on a hosted box can save
  the box as a template, a link shares it with anybody, and Ace can apply it to a box that already runs.
- **Teams in Agentbox Cloud:** invite colleagues who open, start and stop the same boxes, with roles.
- **Daily backups in Agentbox Cloud**, with restore from the panel (where the server provider offers them).
- **Agentbox 0.24.0:** chats say in plain words what happened, steps keep their details after a reload, and Settings →
  About shows what is new.
- **Updates are safer:** two updates at the same time wait for each other, and hand edited settings with an empty
  section no longer stop one.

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
