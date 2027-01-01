# v1 cross-repo interfaces (binding for all work packages)

Date: 2026-11-22. Derived from `00-master-plan.md`; where this file is more specific, this file wins.
Private open-source project of Max Gierlachowski. No employer names, accounts or internal systems anywhere.

## Pins
Source of truth: `packages/providers/src/host/components.ts` and `apps/agentbox/src/host/artifacts.json`
(`bun scripts/pin-artifacts.ts`). Bump the Paseo minor, paseo-mcp and paseo-multi-account together.

| Component | Version |
|---|---|
| Paseo (`@getpaseo/cli`, `@getpaseo/client`, `@getpaseo/plugin`, `@getpaseo/server`) | **0.19.1** exact (paseo-mcp and paseo-multi-account require `>=0.19.0`) |
| Hermes agent | upstream NousResearch **v1.1.1** (commit `4f19896`, checked at install; the wrapper forbids it to install plugins on its own) |
| paseo-mcp | 0.10.0 (release tarball) |
| paseo-multi-account | 1.1.3 (release tarball) |
| hermes-paseo-bridge | 0.3.3 (release tarball; one per Hermes profile) |
| agentbox-ui (component id `hermes-ui`, repo `agentbox-ui`; formerly Hermes UI) | 0.41.0 (release tarball) |
| Node.js | 24.22.3 |
| iroh-gateway / iroh-fetch | 0.6.4 |
| Caddy | 2.11.9 |
| KasmVNC | 1.5.2 |
| Claude Code `@anthropic-ai/claude-code` | 2.1.358 |
| gh | 2.105.0 · glab 1.131.0 |

## Host layout (Ubuntu 24.04, x64 + arm64)
- Service user `agentbox` (uid 10001), `HOME=/home/agentbox`. Edge user `agentbox-edge` (system, no shell).
- `HERMES_HOME=/home/agentbox/.hermes`, `PASEO_HOME=/home/agentbox/.paseo`.
- Claude accounts: `/home/agentbox/.claude-accounts/<slug>/` (= `CLAUDE_CONFIG_DIR`, `.credentials.json` on Linux).
- Vendored components: `/opt/agentbox/vendor/<component>/<version>/`; node at `/opt/agentbox/vendor/node/24.22.3/bin/node`, wrappers in `/usr/local/bin` (`node`, `npm`, `npx`, `paseo`, `claude`, `hermes`).
- Repos: `/home/agentbox/work/<host>/<owner>/<repo>`.
- No component may write outside its home/state dirs at runtime; no component may self-update (pins hold).

## Ports (all bind 127.0.0.1 only, IPv6 never wildcard)
| Port | Service |
|---|---|
| 7777 | agentbox config server (API + Agentbox Setup) |
| 8080 | Caddy local listener (SSH tunnel / `agentbox connect` target) |
| 8081 | Caddy iroh ingress (only the gateway's uid may connect) |
| 8443 | Caddy LAN TLS listener (**the only non-loopback port**, LAN mode only) |
| 8787 | agentbox-ui (unit `agentbox-hermes-ui.service`) |
| 6767 | Paseo daemon (`/api/health`, WS `/ws`) |
| 6901 | KasmVNC web client + websocket |
| 9333 | Chrome CDP (never proxied) |
| 8090 | iroh-gateway admin |
| 8642 | Hermes API server (OpenAI compatible, `API_SERVER_KEY`; used by the setup guide) |
| 8644 | Hermes webhook platform |

## Release artifacts (all GitHub, repo owner `MaxGierlachowski`)
Each repo has a script that builds a **self-contained** tarball (no network/npm install needed at install time, prod deps vendored, platform-independent unless stated) plus a `.sha256` file:

| Repo | Build command (in repo) | Asset | Top-level dir in tarball | Installed by agentbox via |
|---|---|---|---|---|
| paseo-mcp | `npm run release:tarball` | `paseo-mcp-<ver>.tgz` | `paseo-mcp/` | `paseo plugin install <dir>` **and** stdio `node <dir>/<bin>` for Hermes |
| paseo-multi-account | `npm run release:tarball` | `paseo-multi-account-<ver>.tgz` | `paseo-multi-account/` | `paseo plugin install <dir>` |
| hermes-paseo-bridge | `./scripts/release-tarball.sh` | `hermes-paseo-bridge-<ver>.tar.gz` | `hermes-paseo-bridge/` | copy to `$HERMES_HOME/plugins/hermes-paseo-bridge` + `hermes plugins enable hermes-paseo-bridge` |
| agentbox-ui (component id `hermes-ui`) | `npm run release:tarball` | `agentbox-ui-<ver>.tgz` (≤ 0.8.0: `hermes-ui-<ver>.tgz`, dir `hermes-ui/`) | `agentbox-ui/` (bin/, server/, shared/, app/dist-web, node_modules prod) | `node agentbox-ui/bin/agentbox-ui.mjs serve` |

Tarballs are written to `dist/` in the repo, filename versions from package.json/pyproject. Only **agentbox** and **paseo-mcp** may publish GitHub *pre-releases* for now; the other tarballs are attached to the agentbox pre-release by the agentbox release script until Max publishes their own releases.

## agentbox-ui ↔ agentbox
agentbox-ui ≥ 0.9.0 reads `AGENTBOX_UI_*`, with every `HERMES_UI_*` name as a fallback. Box-side names that
keep `hermes-ui`: docs/HANDOFF.md §9.
- Caddy routes `/hermes/*` → `127.0.0.1:8787` with the **prefix stripped** (`handle_path`). agentbox-ui must still emit URLs under `/hermes/` (`AGENTBOX_UI_BASE_PATH=/hermes`): HTML asset URLs, API calls, SSE/WS, service worker scope, manifest.
- `AGENTBOX_UI_AUTH=proxy` + `AGENTBOX_UI_PROXY_SECRET=<secret>`: a request is authorized iff header `X-Agentbox-Proxy-Secret` equals the secret (timing-safe) **and** `X-Agentbox-User` is non-empty. Otherwise 401. Optional `X-Agentbox-Member` (URL encoded): name of the team member who asks on a hosted box. The person with their rights: `X-Agentbox-Actor`, see "People and rights". Token/device-cookie/login flows and the built-in iroh gateway are off in proxy mode (`AGENTBOX_UI_REMOTE=off`).
- `AGENTBOX_UI_PAIRING_URL` (e.g. `/devices?pair=1`): in proxy mode the "Pair device"/remote dialog shows a button that opens this URL instead of minting codes itself.
- `?compose=<urlencoded text>` on the app URL prefills the composer of a new chat (not sent automatically).
- PWA over iroh (phone): pairing link `<ui_url>/#iroh=<endpointId>&pair=<code>&base=/hermes[&relay=<url>[&rt=<its access key>]]`. The PWA uses a persistent iroh identity, calls `POST {base}/api/pair/redeem {code,name}` through iroh-fetch (agentbox's Caddy maps that path to agentbox's device registry and returns `{ok:true}`), then prefixes every API call with `{base}`. Without `base`, behaviour is unchanged (standalone agentbox-ui).
- Box update from agentbox-ui (Settings → About): `GET {base}/api/box/update` and `POST {base}/api/box/update/start {json:{version}}` (oRPC RPC encoding; the answer is `{json: …}`). Caddy maps them, behind the usual forward_auth, to agentbox's `system.update` and `system.updateStart`. `update` answers `{current, latest, available, running, stage, busy, failed}`: `stage` is `install`, `configure` or `restart` while an update runs (null while it downloads), `busy` says that an update would cut off Ace or a coding agent. The app starts the update by itself after the owner updated the app, unless the box is busy; boxes before rc.19 send neither field and the app asks for a tap; `updateStart` accepts only the `latest` it offered and runs that release's `install.sh` with `AGENTBOX_UP=1` in the transient root unit `agentbox-update.service` (`sudo agentbox host apply update <version>`). Boxes before this release answer 404: the app then keeps showing the command.
- Automatic updates: `update` also answers `auto`, and `POST {base}/api/box/update/auto {json:{on}}` (`system.updateAuto`) sets it. It is off until the owner turns it on, on new cloud boxes on (`[cloud] auto_update`). A new release then installs itself between 3 and 5 on the owner's clock, when neither Ace nor a coding agent works. In the same hours services that still use libraries replaced by an Ubuntu update are restarted, whether automatic updates are on or not; needrestart itself leaves `agentbox-*` alone. Boxes before rc.13 answer no `auto` and the app shows no switch.
- Links to Agentbox Cloud in agentbox-ui (Settings → Subscription & server): `GET {base}/api/box/cloud` answers `{json: {dashboard, access, billing, account, newBox}}` (`dashboard` is the list of boxes), or `{json: null}` on a self-hosted box, from agentbox's `system.cloud`. The links go to `/from-box?box=&to=` of the control plane, which switches to the team of the box first. Boxes before rc.15 answer 404 and the app shows no section.
- Ideas for a new chat in agentbox-ui: `GET {base}/api/box/ideas` answers `{json: {ideas: string[]}}`, up to three tasks that fit the owner's work, from agentbox's `onboarding.ideas`. Same path through Caddy as the box update; boxes before rc.11 answer 404 and the app shows none.
- The setup at a glance: `GET {base}/api/box/setup` answers `{json: [{id, done, later, names, card}]}`, the ten parts of "Set up your Agentbox" in a fixed order (`ai`, `you`, `repos`, `accounts`, `toolkit`, `soul`, `routines`, `agents`, `browser`, `devices`), from agentbox's `onboarding.overview`. Each part has its own page in the app; the app links to no page of agentbox for them, and old addresses of the console lead into the app (`apps/web/lib/moved.ts`). With `card` a part is open, fits the owner's work and waits as a card in "New"; `POST {base}/api/box/setup/dismiss {json:{id}}` (`onboarding.dismiss`) puts that card away. Older boxes answer 404 and the app shows nothing.
- Everything else of the setup and the settings of the box: see "Box API for agentbox-ui" below.
- A new box: `/setup` (claim) → `/` → `/hermes/setup`, where the app plays the introduction and leads through the setup in the chat. Agentbox itself only serves `/setup`, `/login`, `/reset` and `/repair/`.
- When the app is down: Caddy sends page loads below `/hermes/` (GET with `Accept: text/html`, not `/hermes/api/`) to `/repair/` instead of an empty 502, 503 or 504. Everything else keeps the plain error, since `/repair/` and `/` find out with a fetch of `/hermes/` whether the app answers.
- An AI for Ace: `GET {base}/api/box/ai` answers `{json: {connected, ready}}` from agentbox's `ai.connected`; `ready` means Ace is up and answers right now, not while it restarts. With `false` the app says so and links to the AI account in its settings. Boxes before rc.12 answer 404 and the app says nothing.
- Health: `GET /api/health` (unauthenticated, loopback) keeps working.
- Env used by agentbox's unit: `AGENTBOX_UI_PORT=8787 AGENTBOX_UI_HOST=127.0.0.1 AGENTBOX_UI_REMOTE=off AGENTBOX_UI_AUTH=proxy AGENTBOX_UI_PROXY_SECRET AGENTBOX_UI_BASE_PATH=/hermes AGENTBOX_UI_DATA_DIR=/var/lib/agentbox/hermes-ui AGENTBOX_UI_PAIRING_URL=/devices/?pair=1 AGENTBOX_UI_NOTIFY_TOKEN PASEO_MCP_URL PASEO_MCP_TOKEN HERMES_HOME SQLITE_TMPDIR=TMPDIR=/var/lib/agentbox/hermes-ui/tmp` (agentbox-ui ≥ 0.9.0; up to 0.8.0 the same names with `HERMES_UI_`).
- Scripts on the box: `POST http://127.0.0.1:8787/api/notify` with `Authorization: Bearer $AGENTBOX_UI_NOTIFY_TOKEN` (loopback only; token and URL are in `$HERMES_HOME/.env` as `AGENTBOX_UI_NOTIFY_TOKEN` / `AGENTBOX_UI_NOTIFY_URL`; boxes from before the rename also keep the `HERMES_UI_NOTIFY_*` lines).
- Native apps (desktop, phone) pair with the same link as the PWA (`base=/hermes`) and prefix every request with `{base}` over iroh.
- Remove remote modes `tailscale-funnel`, `tailscale-serve`, `cloudflare`; keep `off | iroh`.

## Box API for agentbox-ui
Everything agentbox-ui needs for the setup chat, the setup cards and the box settings is below `{base}/api/box/`. The path is the procedure of the agentbox contract (`packages/contract/src/contract.ts`), e.g. `{base}/api/box/ai/status` for `ai.status`; types and limits are in `domain.ts` next to it. The list of open routes is `packages/contract/src/box-routes.ts`, and Caddy names each of them (a test compares the two). The short names above (`update`, `cloud`, `ideas`, `ai`, `setup` …) stay.

- Read: `GET {route}`, with input `GET {route}?data={"json":{…}}` (URL encoded). Change: `POST {route}` with `{"json":{…}}`, without input `{}`. The answer is `{"json": …}`. Errors carry `{"json":{"code","message"}}`; `message` of a 400 can be shown.
- Without a session or a paired device every route answers 401, a route that is not listed 404. Boxes before rc.15 answer 404 to all of them.
- A changing request from another origin gets 403, and no procedure that changes something answers to GET.
- Secrets go in only: a key comes back as `set` and `last4`.
- For lists people read (optional fields, missing on older boxes): `ai/status` has `modelInfo` per provider with `id`, `name` and `current` (the newest of its family, not older than a year). `profiles/list` has `model`, `provider` and `followsAce` (true: the same model as Ace right now; a model, once set, no longer changes with Ace's) and leaves out `default-ace`, the helper in the background. `runs/list` has `action` (`install`, `remove`, `clone`) and `count`, for a translated title. `system/doctor` has a check `assistant.<slug>` per assistant.
- `default-ace` must not listen on the port of Ace's bridge: agentbox takes `hermes-paseo-bridge` out of its enabled plugins at every start.

| Part in the app | Setup id | Routes |
|---|---|---|
| ai | `ai` | `ai/status`, `ai/accountLoginStart` → open `url` → `ai/accountLoginFinish` with the code, then poll `flows/get` until `done` or `error`; `flows/cancel`. `ai/setApiKey`, `ai/removeApiKey`, `ai/accountSetDefault`, `ai/accountRemove`, `ai/hermesLoginStart`, `ai/setHermesModel` (models live in `ai/status`), `ai/probe`. The private claude.ai connections of the coding agents: `ai/connections` (`null` for an account means not read yet, ask again after some seconds) and `ai/setConnections` `{enabled}`, which counts for agents that start afterwards. `ai/connections` has `trusted` (names) on boxes that know `ai/setConnectionTrust` `{name, trusted}` (owner only, counts at once); without it the app hides the switch |
| you | `you` | `onboarding/save` with `name`, `roles`, `about`, `language`, `timezone`, `completed: ["role"]` |
| code | `repos` | `clis/status`, `clis/authStart` (then poll `flows/get`; the SSH key is made and added by itself), `clis/setToken`, `clis/signOut` (a `message` says what is left to do), `ssh/*` (Bitbucket: `ssh/generate`, show `publicKey`, `ssh/check`: not in `registered` means that Bitbucket does not know the key yet, `reachable: false` that the box got no answer), `ssh/replace`, `repos/list`, `repos/clone` (`{repos, projects?: [{name, repos}]}`: each repository becomes a project of its own, those in `projects` share the project of that name, also with ones that are already there, the first is where its chats start; then poll `runs/get`: `steps` names each repository as `running`, `done` or `failed`), `repos/local`, `repos/remove`, `git/identity`, `git/setIdentity` |
| apps, skills | `accounts`, `toolkit` | `catalog/suggest` with `roles` (`items` with `needsAuth` are the apps), `toolkit/get`, `toolkit/apply`; the search and the states are described below. `catalog/search` and `catalog/get` stay for Ace and older apps |
| programs | | `programs/list`, `programs/look`, `programs/signIn`, `programs/answer`, `programs/configure`, `programs/screen`, `programs/type`, `programs/signOut`, described below |
| routines | `routines` | `workflows/list`, `workflows/start` (replaces the one with the same name; `day` is the weekday of a weekly one, 0 is Sunday, left out Monday; `days` holds several and counts before `day`, answers always have it, a box from before it leaves it out), `workflows/stop` |
| phone | `devices` | `devices/pairStart`, `devices/list`, `devices/rename`, `devices/revoke`, `devices/confirm` |
| rules | `soul` | `soul/rules`, `soul/saveRules` (`{rules: string[]}`, one line each, up to 1000 characters); the whole text: `soul/get`, `soul/save`, `soul/regenerate` |
| browser | `browser` | `browser/status`, `browser/setLock`, `browser/open`; the page `/browser/` shows the stream `/browser/stream/`, which only pages of the box's own origin may show in a frame (`frame-ancestors 'self'`, set by Caddy). Done: `onboarding/save` with `completed: ["browser"]` |
| health | | `system/info`, `system/doctor`, `system/services`, `runs/list`, `runs/get`, `runs/cancel`, `runs/events` (POST, server sent events) |
| data | | `GET data/download` (a file), `POST data/restore` (the file as body), `soul/templateUrl` (hosted only, else `null`) |
| sign in | | `auth/me` (`hasPassword` is false on Agentbox Cloud), `auth/changePassword` (ends every session, also this one) |

`ssh/replace` and `repos/remove` delete something, so they take two calls. The first one, without `confirm`, changes nothing and answers `done: false` with what is at stake and a `confirm`. Warn with that, then send the `confirm` back. If the state changed in between (new commits, another key), the answer is `done: false` again with the new state.
- `ssh/replace` `{confirm?}`: `automatic` are the hosts where the box swaps the key itself, `manual` those where the owner has to add the new one, `leftover` those where the old key stays until the owner deletes it. The last answer has the real outcome, so show it: a host can move from `automatic` to `manual`. Servers where the owner put the key by hand are not known to the box, so always mention them.
- `repos/remove` `{path, confirm?}` with `path` from `repos/local`: `changedFiles`, `unpushedCommits`, `stashes`, `ignored` (files git leaves out, such as `.env`) and `worktrees` (further working copies, also deleted) exist only on the box. All empty means nothing is lost. `agents` names the coding agents that work in the project right now, in a turn or in the background; `null` means the box could not find out, so do not show it as "none". Ace's own chats are not in it: Hermes only tells how many run, not in which folder. The project is archived, its chats stay.

**Finding and connecting apps and skills**
- `catalog/find` `{q, kind: "mcp" | "skill"}` is the one search for every place in the app. Without `q` it answers what is popular. `trust` is `verified` (picked and tried by Agentbox) or `community` (from the MCP Registry or skills.sh, by anybody). `offline: true`: the directory did not answer, only the box's own catalog was searched. `catalog/repoSkills` `{url}` lists the skills of a repository.
- `catalog/look` `{id}` shows what would be installed and runs nothing: address or program, version, keys, for a skill its text and files. For community items it holds `accept`. `toolkit/apply` `{add: [id], accept: {id: accept}, env, targets}` refuses a community item without it, and also when the item changed since. Ace (the CLI identity) cannot install community items at all.
- `toolkit/addServer` `{name, server, secrets, accept: true, targets?}` adds a connector by hand. `secrets` are headers of an address or environment variables of a program; no answer ever holds them.
- `toolkit/connections` lists the installed connectors with `state`: `connected` (the service answered), `login` (sign in missing), `key` (a value is missing: `toolkit/apply` with `env`), `error`, `checking` (ask again after some seconds). `toolkit/check` `{id}` asks the service now.
- `toolkit/connect` `{id, origin}` with `origin = location.origin` of a page served by the box: open `url` in a new tab, poll `flows/get`. The service sends the owner back to `{origin}/api/connect/callback`, a small page of the box. Leave `origin` out where the app does not run on the box's own address (phone app): the consent page then opens in the box browser.
- Google on a hosted box (ADR 0023): `catalog/look` answers `viaCloud: true` and no `keys`. `toolkit/connect` `{id}` then returns a `url` of the panel that the owner opens in any browser of their own; poll `flows/get` as usual. Where the control plane does not offer it, `viaCloud` is false and the item asks for the owner's own client as before.
- `catalog/fitting` answers three to five apps for the owner's work that are not installed yet, best first. `repo` names a repository on the box that uses the app already (read from its `package.json` and the like), otherwise it is null.
- `catalog/look` answers `agentsOnly: true` for a service that lets Claude Code in but no app it does not know (Figma, `only: claude-code` in the catalog). Claude Code then signs in itself, once per Claude account, and talks to the service without the box. `toolkit/connect` always opens the consent page in the box's browser, because it comes back to a port on the box; never open its `url` elsewhere. With several accounts `toolkit/connections` stays at `login` until all are signed in, and `message` names the next one. Ace and the other assistants cannot have such an item.
- `writes/list` lists the writing calls that wait for the owner (Google only): `{id, connector, name, target, tool, args, askedAt}`. `writes/answer` `{id, allow}` counts for that one call with exactly those values; Ace (the CLI identity) may not. A question stays open for 30 minutes. The box also sends a notification (`POST /api/notify`).
- `toolkit/targets` and `toolkit/setTargets` `{id, targets}` say who may use an item: `ace`, `profile:<slug>`, `agents`. Everybody may unless the owner takes somebody out, also assistants that are added later.
- `skills/table` holds which skill Ace has (target `ace`) and which the coding agents have in each repository (target = its path): `suggested`, `selected` and `saved`. `skills/saveTable` `{targets: {[id]: [skill ids]}}` replaces the choice of exactly the targets it names; `run` installs what is missing. Everything stays on the box, the repositories do not change.

**Programs (command line tools) and their sign in**, ADR 0024
- `programs/list` holds what is installed: `trust`, `version`, `newVersion` (install it again with `toolkit/apply`), `flow` (a sign in that is under way) and `signIn` (`null`: it needs none). `signIn.state` is `in`, `out` or `checking` (ask again after some seconds), `startsHere` means that a code or a question comes before the page, `command` is the sign in of the owner's own program, which they may change.
- `programs/signIn` `{id, command?}` starts the sign in, then poll `flows/get`. `url` is the page to open, `code` what to enter there. With `inBox` the page answers to the box itself: it is already open in the box browser, so show `/browser/`. `question` is what the program asks: `options` to pick from (`more`: there are further ones), or a text field, hidden with `secret`. Page and question can come together, one question after another.
- `programs/answer` `{flowId, question, option | text | more}` with `question` = its `id`. A 400 means that it is over, look at the flow again. `programs/signOut` `{id}`.
- `programs/look` `{text, command?}` finds a program of the owner's own (ADR 0031): a name or address at npm or PyPI, an install line (`npm i -g x`, `pipx install x`, `uv tool install x`), a vendor's `curl -fsSL https://… | bash`, the address of a download, or a GitHub repository or release (the download for Linux and this processor is picked). It runs nothing; downloads and scripts are only fetched for their checksum. The answer: `source` (`npm`, `pypi`, `download`, `script`), `runs` (what is fetched), `sha256`, `pinned` (false for scripts), `warning` (show it before the confirmation), `command` (for downloads and scripts a guess: call `look` again with `command` to change it, which gives a new `id` and `accept`). Install it with `toolkit/apply` `{add: [id], accept: {id: accept}}`. PyPI needs uv (`requires: cli.uv`, added with it).
- `programs/list` items have `source` (also `host` for gh, glab and the like), `command` (what Ace and the agents type) and `setup`: `null` for programs Agentbox knows, otherwise `{command, check, signOut, env, secrets, renew}` of the owner's own program (`check` and `signOut` may be `null`). `secrets` holds names only.
- `programs/configure` `{id, command?, check?, signOut?, env?, secrets?, renew?}`: `command` is what signs in or sets up (`login`, `auth login`, `config`, `init`, any subcommand), `check` what ends with 0 while it is set up (`""`: none), `signOut` what ends an old session before a renewal (e.g. `logout --force`, `""`: none), `env` replaces the variables that are not secret (a name or value that looks like a key is refused, as are `PATH`, `LD_*` and the like), `secrets` `{NAME: value | null}` sets or removes secrets; enter them masked. `renew: true` lets the box run the setup again by itself when the check fails after a setup that worked (needs a check and a secret), e.g. a token's session of 2 hours: the box checks such a program every two minutes, runs `signOut` (if set) and then the setup. Answers the program.
- When the questions of a sign in are read wrong, show the program's terminal: `programs/screen` `{flowId}` → `{lines, cursor: {row, col}, state}`, poll it; `programs/type` `{flowId, text?, secret?, keys?}` types `text` (no line break; `secret` masks it in every later screen) and then presses `keys` (`enter`, `tab`, `escape`, `backspace`, `space`, `up`, `down`, `left`, `right`, `ctrl-c`, `ctrl-d`), and answers the screen. Only the flows of `programs/signIn` can be typed into.
- `programs/look`, `programs/configure`, `programs/screen` and `programs/type` are the owner's alone (not an admin's); Ace (the CLI identity) may not call them. `programs/signIn` and `programs/answer` need `apps.manage` for programs Agentbox knows, but for an own program (`setup` not `null`) only the owner: others get a 409 `missing_right`, Ace too. The same holds for `toolkit/apply` with an own program in `add`. Hide those actions from anyone but the owner. Boxes before rc.18 answer 404 to `programs/*`, before rc.24 to `programs/configure`, `programs/screen` and `programs/type`.

State of the setup, the same on every device: `setup?data={"json":{"all":true}}` lists the parts with `done` (the box checked it), `later` and `card`. "Later" is `onboarding/save` with `later: [id]`, "I don't need this" is `setup/dismiss`. Always send `all`: without it the box leaves out `you`, `routines`, `agents` and every part added later, because agentbox-ui before PR 208 breaks on parts it does not know. The chat goes on at the first part that is neither `done` nor `later`. Its end is `onboarding/complete`; `onboarding/get` then has a `finishedAt`. An introduction that was played elsewhere is saved with `introSeen: true`. Free text to Ace goes through `guide/*` once `ai` answers `ready`. Ace only answers there: the box refuses installs he starts on his own meanwhile. Catalog names, summaries, first tasks and routines come in German when the owner's language is German (`catalog/de.yaml`), otherwise in English.

The kinds of work in the app are these roles: software `developer`, finance `finance`, founder `founder-ops`, support `support`, marketing `designer-marketer`, personal `personal`, own words `custom` with `about`.

A hosted box reports `setup_in_app: true` in its callback, so the control plane opens the setup at `/hermes/setup`.

The mock server (`bun run --cwd e2e mock`) serves all of this at `http://127.0.0.1:7799/hermes/api/box/`.

## People and rights
ADR 0025. Types: `packages/contract/src/members.ts`; rights, roles and rules: `rights.ts`; the right of each procedure: `access.ts`. agentbox-ui has `rights.ts` as `shared/rights.ts` (there `node scripts/sync-rights.mjs`, its CI compares). **A box from before the team answers 404 to `members/*`, `/api/join/*`, `/api/signin`, `signin/*`, `devices/add` and `devices/confirm`**: the app then shows no team and allows everything.

- **A missing right is a 409 with the code `missing_right`, never a 401 or 403**, because the apps sign the device out on those. The box: `{"json":{"code":"missing_right","message":…}}` (`new ORPCError(MISSING_RIGHT, { status: 409, message })`), agentbox-ui: `{"error":…,"code":"missing_right"}`. Other refusals (giving more than one has, the last owner) are a 400 whose `message` can be shown.
- **Own cards**: `cards.own` and `approvals.answer` count for cards somebody created or is in charge of, and for all with `cards.all`. Use `mayChangeCard`, `mayAnswer`, `mayAssign`, `seesProject`, `mayGive`, `mayManage`, not checks of your own. Save rights only through `completeRights`. `writes/*` belong to no card and no project: they need `approvals.answer`, `cards.all` and `projects: null` (the last one in the handler).
- **Who is asking**: `/api/auth/check` answers `X-Agentbox-Actor`, Caddy passes it to agentbox-ui and drops one from outside. It is base64url of JSON `{id, name, color, role, rights, projects, device}` (`encodeActor`, `decodeActor`). `projects: null` means all. `decodeActor` answers null for a missing or broken header: with `AGENTBOX_UI_MEMBERS=1` (set by agentbox's unit once the box sends the header) nobody is let in then, without it there is one person who may do everything. `X-Agentbox-User` and `X-Agentbox-Member` stay.
- **After a change** agentbox calls `POST http://127.0.0.1:8787/api/internal/members` with `X-Agentbox-Proxy-Secret` and `{people: [{id, gone, actor}]}` (`MembersChanged`; `actor` is what `X-Agentbox-Actor` holds, null when gone), and once with everybody after its own start. agentbox-ui ends the live connections of these people; the app connects again, reads `members/me` and has the new rights. Caddy answers 404 to everything below `/hermes/api/internal/`.
- **Ace** (the CLI identity) may change nothing in `members/*`, let no device in and not reach `signin/*`: `NOT_FOR_ACE` in `access.ts` names everything that is closed to him. For the rest he may do what everybody may for whom he works right now: agentbox asks `GET http://127.0.0.1:8787/api/internal/asking` → `{people: [id]}`. Without an answer he only reads as soon as two people use the box.
- **A new device**: agentbox calls `POST http://127.0.0.1:8787/api/internal/signin` with `X-Agentbox-Proxy-Secret` and `{person, device: {id, name}, at}` (`at` in Unix seconds) when somebody signs in on a device they did not have yet; not for the first one of a person, nor for pairing and joining. agentbox-ui puts it into the inbox of this person. "That was not me" is `devices/revoke` `{id}`, which everybody may call for their own devices, and then the page for a new password.
- **Notices for some people**: `POST /api/notify` takes `people: [id]`.
- **The box's browser** needs `browser.use`: Caddy asks `/api/auth/check?for=browser`. When somebody loses it, `host apply reload caddy` ends the open streams, and everybody who still may comes back by themselves.
- **The first person is the owner**: who claims the box, or the Cloud account that ordered it. Everybody signs in the same way, with a mail address or a username (unique, no `@`) and a password. A device paired with a code belongs to who showed the code: `devices/pairStart`, `devices/list` and the answer of `pair/redeem` name the `person` `{id, name}`.

| For | Routes below `{base}/api/box/members/` |
|---|---|
| everybody | `me` (rights, projects, `hasPassword`, `team.people`: with 1 nothing shows who did what; `device` `{id, name, confirmed}` or null in a browser), `updateMe`, `setPassword` `{current?, next, signOutDevices?}` (`current` only when there is one already; `auth/changePassword` stays for older apps), `directory` (names and colors by id, also of those who are `gone`), `team` |
| people | `list`, `sync` (asks the Cloud now), `update` `{id, role?, rights?, projects?}` (`rights: null`: back to the role's; `asInCloud: true`: follows the Cloud team again), `suspend`, `remove`, `resetLink` (`{link, lanLink, expiresAt}`), `transfer`. Devices of somebody: `devices/list` `{person}` |
| invitations | `invites`, `invite`, `inviteRenew` (both answer the links, once), `inviteRevoke`, `inviteSend` `{id, link}` (the box keeps no link, so the app sends it back to have it mailed; the box takes only code and key from it, checks both and builds the address itself, and logs neither) |
| roles | `roles`, `saveRole`, `removeRole` `{id, instead?}` |
| rest | `saveTeam`, `activity` (`before` = the last `next`), `mail`, `saveMail`, `testMail` |

**Joining**, open without a sign in and rate limited (429), also below `/hermes` for the app over iroh. Never 401 or 403.
- Link: `<ui_url>/#iroh=<endpointId>&base=/hermes&invite=<code>&key=<one-time iroh secret key, hex>[&relay=<url>[&rt=<token>]]`, in the same network `https://<lan>:8443/join/#invite=<code>`. New password: the same link (`join/look` says `kind: "password"`), in the same network `/reset/#code=<code>`. The key reaches `INVITE_KEY_PATHS` only.
- `POST /api/join/look` `{code}` → `{kind: "invite" | "password", team, name, email, invitedBy, expiresAt}`. A link that does not work: 410 (404 for an unknown one) with `{error, reason}`, `reason` is `expired`, `used`, `revoked`, `renewed` or `unknown`.
- `POST /api/join/redeem` `{code, name, login, password, device?: {irohId, name, kind}}`. Everybody chooses an address or username and a password. `device` is the app's own lasting id (it connects with that from then on); without it it is a browser and gets the session cookie. Answers `{ok: true, person: {id, name}, server}`, `server` is the host to enter on other devices (`signin/door`'s domain, on a hosted box its own) or null; 409 with `error` when somebody signs in with that `login` already, and with the `reason` `other_person` when the device belongs to somebody else.
- `POST /api/join/password` `{code, password}`.

**Signing in** (ADR 0026). In a browser in the box's own network: `POST /api/auth/login` `{login, password, remember?}`, `login` is the mail address or username (without it, from older pages, the owner). `POST /api/setup/claim` takes `login` too, `email` still works.

On a new device, at the address somebody entered as server. Types: `signin.ts` in `packages/contract` (box) and in `packages/cloud-contract` (Worker and edge); they share no code, so change both. Open for every origin (`Access-Control-Allow-Origin: *`, `Access-Control-Expose-Headers: Retry-After`), no cookie is read or set, bodies are never logged.

| Route | Who | Answer |
|---|---|---|
| `GET /.well-known/agentbox` | both | `{v: 1, kind: "cloud" \| "box", name}` |
| `POST /api/signin` `{login, password, device: {irohId, name, kind}}` | box | `{person: {id, name}, box}` with `box` = `{name, endpointId, base, relay: {url, token?} \| null}` |
| the same | Cloud | `{person: {name}, boxes: [{id, name, team, host, ready, ticket}]}`, `ticket` is null while a box is not ready |
| `POST /api/signin/start` `{device, challenge}` | Cloud | `{id, code, url, expiresAt}`: show the four digits, open `url`. `challenge` is base64url of SHA-256 of `verifier` |
| `POST /api/signin/finish` `{id, verifier}` | Cloud | 202 `{pending: true}`, then once the boxes as above |
| `POST https://<host>/.edge/device` `{ticket}` | edge | `{person, box}`, as `devices/add` of the box answered |

- Refusals are `{error, reason}`: 400 `password` (wrong or unknown, not to be told apart), 400 `browser` (Cloud, after the right password: go on in the browser), 429 `wait` with `Retry-After`, 409 `suspended` (after the right password), 409 `other_person` (the iroh id belongs to somebody else), 409 `update` (edge: the box answered 404 to `devices/add`), 404 `ticket` (used, expired, no access any more). Never 401 or 403.
- When the answer comes, the device is in the list of the gateway, which needs a few seconds to read it: the app keeps trying for ten.
- `devices/add` `{irohId, name, kind}` → `{person, box}` for the caller, only at `/api/rpc/devices/add` (the edge calls it with its signed identity). The refusals are its error `code`.
- **An older device**: `members/me` has `device.confirmed: false`. "Yes, that is me" is `devices/confirm` `{}`. "No" is `POST /hermes/api/signin` over the existing connection with the own `irohId`: the box compares it with `X-Iroh-Remote-Id` and gives the device to the new person. `devices/list` has `confirmed` for the settings (missing on older boxes).
- **From outside a self-hosted box** (`box.manage`): `signin/door` → `{domain, targets: {lan, local}, key: {createdAt} | null}`, `signin/saveDoor` `{domain | null}`, `signin/checkDoor` → `{result: "ok" | "name" | "unreachable" | "certificate" | "other", message}`, `signin/makeKey` → `{key, endpointId, relay}` once, `signin/removeKey`. The key reaches `SERVICE_KEY_PATHS` only. The sign-in service (`apps/signin`) holds it, answers the same two ways at its own domain, and `checkDoor` counts it as `ok`. The domain is one line in `/etc/agentbox/door.caddy` (`host apply door`), which Caddy imports before everything else: below it `/` leads to `<ui_url>/#server=<domain>`, the two ways answer and the rest is 404, also when a proxy names the domain in `X-Forwarded-Host` only.

**What agentbox-ui adds to its own API** (parts M4 and M6 build against this; people are ids of `directory`):
- a card: `createdBy`, `assignee` (`CardPeople`); a message: `by`; `resolution.by` of an answered question stays as it is, the person is `resolution.person`.
- `POST /api/sessions/:id/assign` `{person: id | null}`.
- History of a card: `GET /api/sessions/:id/history` → `{entries: [{at, by: {kind: "person" | "ace" | "automation", id, name}, action, target}]}`.
- `GET /api/people/prefs`, `POST /api/people/prefs` `{notify: "mine" | "all"}` for the one who asks.

Mock with several people: `MOCK_PRESET=team bun run --cwd e2e mock`, then `POST /__mock/as {"person": "person_ada" | "person_diana" | "person_jonas" | "person_mia"}` signs in as owner, admin, member or viewer. It checks rights like the box. Everybody but Mia (username `mia`, no password) signs in with their address and the password of the mock. `POST /__mock/reset {"preset": "team", "cloudOwner": true}` is a hosted box whose owner has no password yet.

Mock for signing in (`e2e/mock-server/sign-in.ts`): it answers as a box; `MOCK_SERVER=cloud` or `/__mock/reset {"preset": "team", "signIn": {"server": "cloud", "boxes": 2, "needsBrowser": true, "oldBox": true}}` makes it the Cloud and its edge (`host` is the mock itself, over http). `POST /__mock/connect {"code", "person"}` confirms in the browser. `POST /__mock/as {"device": "dev_laptop"}` is a device from before that has to be asked. The domains `name.`, `unreachable.`, `certificate.` and `other.example.org` fail the check that way.

## Connected boxes
ADR 0028. `BOXES_ON` in `packages/contract/src/boxes.ts` switches all of it; off, everything below answers 404 and a single box turns it on with `[features] boxes = true` in `/etc/agentbox/config.toml` and `sudo agentbox up`. While it is on, agentbox-ui runs with `AGENTBOX_UI_BOXES=1` and names `boxes: true` in `/api/health`. The app shows only what agentbox-ui names.

Types: `boxes.ts` (procedures, handshake), `peer.ts` (messages, link, what the two servers of a box tell each other). `peer.ts` imports nothing; agentbox-ui has it as `shared/peer.ts` (`node scripts/sync-rights.mjs`, its CI compares).

- **Procedures** `{base}/api/box/boxes/*`: `list` for everyone (without `boxes.connect` only `active` and `ended` ones, `details: null`), the rest needs `boxes.connect` and is closed to Ace. States: `invited` → `confirm` (here somebody compares `details.code`) → `active` → `ended`; on the box that takes the link `waiting` → `active`. Refusals are a 409 with a `code` of `BOX_REFUSALS`, whose text can be shown.
- **Link**: `<web app>/#box=<code>&at=<endpoint id>&key=<one-time iroh secret key, hex>[&relay=<url>[&rt=<token>]]`, only through `writeBoxLink` and `readBoxLink`. It works once, for 7 days, and only `boxes/invite` ever answers it.
- **Box to box**, `POST /api/peer/*` on 7777 over iroh, JSON with `v: 1`, fields nobody knows are left out:

| Route | Key | Body → answer |
|---|---|---|
| `look` | link | `PeerLook` → `PeerLookAnswer` |
| `join` | link | `PeerJoin` with `commit`, the SHA-256 of the own key → `PeerJoined` with the other key; the link is used then |
| `reveal` | link | `PeerReveal`, the key behind `commit` → `{ok: true}`; now both show the six digits |
| `ready` | connection | `PeerPlain` → `{ok: true}`, the inviting side confirmed |
| `messages` | connection | `PeerMessages` → `MessageResults`; a message without a result is sent again |
| `hello` | connection | `PeerHello` → `{ok: true}`: name, person, address or relay changed, or the box is back |
| `end` | connection | `PeerPlain` → `{ok: true}` |

  Refusals of `look`, `join` and `reveal`: 409 `{error, reason}` with a reason of `BOX_REFUSALS`. The caller is only ever told apart by `X-Iroh-Remote-Id`.
  After a disconnect the other box gets 410 `{reason: "ended"}` until it knows, a newer `v` gets 409 `outdated`. Every other key, a paired device too, gets 404. The key of a link is let in 7 days longer than the link works, so that it can say `expired`, `used` or `revoked`.
- **Delivery** (`apps/agentbox/src/peers/courier.ts`): one thing after the other for each connection, tried again after 5 s, 15 s and then every 30 s, given up after 7 days. A `hello` or anything else from the other box sends at once what waits. The same message id again gets its first result, with another content `changed`.
- **The six digits** are the same on both sides: the first 4 bytes (big endian) of SHA-256 over the endpoint ids of the inviting and the other box, the new keys of the two in the same order, and the code, joined with `\n`; modulo 1000000, with leading zeros.
- **On the box**, with `X-Agentbox-Proxy-Secret` and without `X-Agentbox-Via` (Caddy answers 404 to `/api/internal/*`): agentbox → agentbox-ui `POST http://127.0.0.1:8787/api/internal/boxes` (`BoxNews`); agentbox-ui → agentbox `POST http://127.0.0.1:7777/api/internal/boxes/send` (`BoxSend`), `GET http://127.0.0.1:7777/api/internal/boxes`. `{connections}` is always the whole list, ended ones included, `{results}` can come twice. Send answers 409 when the connection is not active.
- **What people hear of a connection** (somebody accepted, connected, not confirmed, disconnected) comes from agentbox, to the person in charge. The activity log has `boxes/invite`, `inviteRevoke`, `inviteRestore`, `accept`, `confirm`, `reject` and `end`.
- **Mock**: `POST /__mock/reset {"preset":"team","boxes":true}` or `MOCK_BOXES=1`: two connections, `demoBoxLink("studio")` and one link per refusal; `POST /__mock/boxes {"id","does"}` plays the other box.

## Paseo daemon (agentbox-paseo.service)
`paseo daemon run` with `PASEO_HOME=/home/agentbox/.paseo`, config: `daemon.listen=127.0.0.1:6767`, `features.webUi.enabled=false`, `daemon.mcp.injectIntoAgents=true`, `daemon.browserTools.enabled=false`.
Relay (ADR 0029): `daemon.relay.enabled` is the owner's switch. Agentbox UI changes it through the daemon's config API (`set_daemon_config_request {config:{relay:{enabled}}}`), which takes effect without a restart. The unit sets no `PASEO_RELAY_ENABLED` (it would make the setting read-only). `install-paseo.sh` and `agentbox up` write `false` only when `config.json` has no value, because Paseo's default without one is on; an existing value is kept.
Claude accounts = provider entries in `$PASEO_HOME/config.json`: `agents.providers.<slug> = {extends:"claude", label, enabled, env:{CLAUDE_CONFIG_DIR:"/home/agentbox/.claude-accounts/<slug>"}}`. Login per account: `CLAUDE_CONFIG_DIR=… claude auth login --claudeai` (URL + paste-code, driven by agentbox in a PTY), check with `claude auth status`.

What the coding agents get (`apps/agentbox/src/paseo/homes.ts`): Claude Code reads skills and connectors only from the directory of its account. Agentbox links the skills of `~/.claude/skills` into each account and writes the installed connectors with target `paseo` into its `.claude.json`, at the start of the service, after an install and for a new account. Each item is given once (`agentbox.json` in the directory), so what the owner removes from one account stays removed. Connectors that need a key stay with Ace.

Permissions: agents start in Claude Code's `auto` mode. The claude.ai connections of the account stay on, but every use asks (`permissions.ask: ["mcp__claude_ai_*"]` in `/etc/claude-code/managed-settings.d/50-agentbox.json` and in each account's `settings.json`). Ace cannot allow these (`ownerOnly` in paseo-mcp's stdio config), only the owner can, in the app. The names of such requests start with `mcp__claude_ai_`.

Trusted connections (ADR 0030, 0032): the owner may let the coding agents use single connections without asking (`ai/setConnectionTrust {name, trusted}`, owner only, never Ace's CLI token, at most 200). The names live in `/var/lib/agentbox/state/trusted-connections.json`; a missing or broken file trusts nothing. With none trusted the rules stay `ask: ["mcp__claude_ai_*"]`. With some, that rule gives way to `allow: ["mcp__claude_ai_Doop_VPS_Design", …]` (one per trusted connection) and a PreToolUse hook on `mcp__claude_ai_.*` (`timeout -k 2 10 env AGENTBOX_LOG_LEVEL=silent /usr/local/bin/agentbox connection-trust || exit 2`, `timeout: 60`) that reads the list on every call and answers `ask` for every other name, also one added later; a failing or slow hook blocks the call. The tool name part is the connection's name with each run of other characters than letters, digits and `-` turned into one `_`. The service writes this into the accounts' `settings.json` and then runs `sudo agentbox host apply claude-rules` (no input: root renders the managed file from the list; `agentbox up` does the same, which brings older boxes along and removes the rules of earlier versions). Running agents follow within seconds. `ownerOnly` stays `mcp__claude_ai_*`: trusted connections ask nobody, all others ask the owner.

## paseo-mcp
- Plugin installed into Paseo (HTTP endpoint + events/webhooks). README section "Headless Linux / agentbox" must state: the plugin's HTTP MCP URL on the box, how read/write tokens are created non-interactively (CLI command or file), and the webhook/event config.
- Stdio for Hermes: `node /opt/agentbox/vendor/paseo-mcp/<v>/paseo-mcp/<bin>` with `PASEO_MCP_CONFIG=/home/agentbox/.config/paseo-mcp/config.json` (`daemonUrl: ws://127.0.0.1:6767/ws`, `allowedRoots: ["/home/agentbox/work"]`, `originLabel: "hermes"`, `accounts`, `defaultAccount`, `events`).

## hermes-paseo-bridge
- Hermes plugin id `hermes-paseo-bridge`. Receives Paseo agent events (paseo-mcp webhook to a **loopback** receiver, or long-poll) and injects a follow-up into the Hermes session that started the agent. Config via plugin config in `$HERMES_HOME/config.yaml` (`plugins.entries.hermes-paseo-bridge.*`) and/or env; README documents every key agentbox must render (receiver port, webhook secret, paseo-mcp URL/token).

## Rules for every agent
- Never run login/auth commands with Max's accounts; never touch `~/.hermes`, `~/.paseo`, `~/.claude*` on the Mac. Use temp HOMEs or Docker for experiments.
- Never print or commit secrets. No employer references.
- Work on branch `v1`, small commits, lint+tests green, push branch, open a **draft** PR against `main`. Never merge, never force-push `main`.
