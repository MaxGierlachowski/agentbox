# Handoff: how to continue Agentbox

Everything needed to pick up Agentbox on any machine, by a human or by an AI agent. Read this first,
then `AGENTS.md` (code rules), [docs/plan/cloud.md](plan/cloud.md) (the plan to the hosted MVP) and the
pinned [Roadmap issue #28](https://github.com/MaxGierlachowski/agentbox/issues/28).

Last updated: 2027-01-01 · Current release: **v0.1.0-rc.25** (pre-release) · Cloud plan: [docs/plan/cloud.md](plan/cloud.md)

---

## 1. Product goal (owner's brief)

- A user only needs a VM. Either they set it up themselves (`curl … | sudo sh`, then `agentbox up`)
  or they use the hosted cloud version (later: signup, 7-day free trial, we start the VM).
- They open one URL, enter a one-time code from the console, and go through a short guided
  onboarding. They should never notice the individual open-source projects underneath.
- **Two separate UIs:**
  1. **Agentbox Setup** (served by the agentbox binary, `apps/web`): only setup, extension and overview
     of the box: what is installed, which capabilities it has, what it can access.
  2. **Agentbox** (formerly Hermes UI, repo and component `agentbox-ui`): the daily workspace once the box is set
     up. Hosted and connected automatically; phone and laptop pair over iroh.
- **Stack, installed and wired automatically:** Paseo (+ paseo-multi-account, paseo-mcp),
  Hermes agent (+ hermes-paseo-bridge plugin), Agentbox, a streamed Chrome for site logins.
- **Removed for good:** Plane, MetaMCP, CloudCLI, Tailscale. **Remote access only via iroh**, except
  Paseo's relay for the Paseo mobile app, off until the owner turns it on in Agentbox UI (ADR 0029).
- **Onboarding with the least possible manual work**, aiming at "first task sent" as fast as possible:
  connect AI → pick a role (developer, manager, …) → skills and MCPs preconfigured for that role,
  extendable through autocomplete over a large library (no repo browsing, no uploads) → pre-filled
  Hermes SOUL files → CLIs (gh, glab, …) with guided auth → SSH keys and repos → AI-drafted agent
  profiles → site logins in the streamed Chrome → hand-off into Agentbox with the first task prefilled.
- **Benchmark for v1:** a power user's local agent setup (orchestrator agent delegating to Paseo coding
  agents, logged-in Chrome for agents, mail via MCP, cron routines, specialist bot profiles,
  multi-account switching, phone access) must work on a clean Ubuntu 24.04 VM after the CLI and
  the onboarding.
- **Later:** organisations. A manager builds e.g. a finance profile (skills, MCPs, knowledge) and
  shares it; boxes of the org get it automatically.
- The product page (`apps/landing`, agentbox.mxgi.io) names every involved open-source project and how they fit together.

## 2. Repositories

| Repo | Role | Release |
|---|---|---|
| [agentbox](https://github.com/MaxGierlachowski/agentbox) | Installer, config UI, onboarding, catalog, iroh gateway, `agentbox connect`, and (planned) the cloud control plane and `infra/` | v0.1.0-rc.25 |
| [agentbox-ui](https://github.com/MaxGierlachowski/agentbox-ui) | The Agentbox app, formerly Hermes UI (repo renamed from `hermes-ui`): workspace UI (Kanban, chat, inbox + automations, PWA, desktop and phone app, iroh pairing). The box pins a `main` release; component id on the box stays `hermes-ui` (§9) | v0.41.0 |
| [paseo-mcp](https://github.com/MaxGierlachowski/paseo-mcp) | MCP server: orchestrator agents start/steer Paseo agents | v0.10.0 |
| [paseo-multi-account](https://github.com/MaxGierlachowski/paseo-multi-account) | Paseo plugin: several Claude accounts | v1.1.3 |
| [hermes-paseo-bridge](https://github.com/MaxGierlachowski/hermes-paseo-bridge) | Hermes plugin: Paseo agent events continue the Hermes session that started them (one per profile) | v0.3.3 |
| [hermes-agent](https://github.com/MaxGierlachowski/hermes-agent) | Fork, reference only. Agentbox installs **pinned upstream** NousResearch Hermes (v1.1.1) | – |

The versions above are what the box installs (main of agentbox). Pins: `packages/providers/src/host/components.ts`
(Paseo 0.19.1, Hermes, CLIs) and `apps/agentbox/src/host/artifacts.json` (`bun scripts/pin-artifacts.ts`).

## 3. Where the knowledge lives

- `docs/plan/00-master-plan.md`: decision-complete v1 plan (architecture, conflicts C1–C19,
  work packages, spikes, risks, out of scope §18, cloud design hooks §19).
- `docs/plan/01–05`: research behind the plan (benchmark, repo audit, UX + catalog research,
  browser + runtime, fact-check review). `docs/plan/v1-interfaces.md`: contracts between repos and pins.
- `docs/adr/0008–0012`: the v1 decisions (stack, one iroh gateway + device registry, OTP/LAN first
  access, native workloads without containers, catalog sources). 0004–0007 are superseded.
  0029 amends 0009: Paseo's relay is the owner's switch, off by default.
  0030: the owner may trust single claude.ai connections; all others, also new ones, keep asking.
  0032: they ask through a PreToolUse hook; 0030's rules grew too large for auto mode's check.
  0031 extends 0024: any program of the owner (downloads, GitHub releases, PyPI, install scripts), its setup
  and secrets.
- `docs/spikes/`: results of spikes S1–S9 (all passed; S7 phone stream deferred).
- `docs/vm-test.md`: step-by-step acceptance test on a clean Proxmox VM.
- `docs/release-notes.md`, GitHub Releases: what each rc contains.
- `e2e/video/`: re-record the setup video for any release (`record.sh`).
- GitHub issues + milestones: everything still to do (see §5).

## 4. State (2026-11-23)

**Done and verified**
- All v1 work merged to `main` in all five repos; Pages live with the landing page and the installer:
  `curl -fsSL https://maxgierlachowski.github.io/agentbox/install.sh | sudo AGENTBOX_UP=1 sh`
- Clean Ubuntu 24.04 (arm64 systemd container and x64 GitHub Actions VMs): install → 9/9 services
  healthy in ~3 min, idempotent re-run, OTP claim, all 9 onboarding steps through the real UI, real
  catalog + live MCP Registry search, Claude sign-in link and GitHub device code shown, streamed
  Chrome, toolkit install, hand-off into Agentbox with the first task prefilled, laptop paired over iroh.
- Setup video (3:13) and a short cut (1:16) recorded from the public one-liner.
- agentbox-ui plays video attachments (`MEDIA:` mp4/webm/mov with range requests) since 0.3.1.

**Not yet verified (needs real accounts)**
- Completing real Claude / GitHub / GitLab / Google logins, a Paseo agent run on a real account,
  bridge follow-up into the Hermes session, phone pairing. → issue #4.

**Known limitations in v1**
- Agents run under the same uid as the config server and secrets (#9).
- One active Claude account for all agents (#10).
- Releases are checksum-verified only, no signature yet (#5).

**Decisions taken by default (change if you disagree)**
1. No own domain yet: installer and landing on GitHub Pages; base URL is one constant
   (`AGENTBOX_BASE_URL` in `install.sh` and `apps/agentbox/src/release.ts`).
2. paseo-mcp ships as GitHub Release tarballs (the npm name `paseo-mcp` belongs to someone else).
3. Paseo pinned to 0.17.x; Hermes to upstream v0.23.3 (never `canary`/`rc` tags).
4. Hermes with a Claude subscription needs its own OAuth paste-code step; an Anthropic API key is the
   alternative (#8).

**Since rc.4 (2026-11-30)**
- The box serves the current Hermes UI line (0.4.0, one codebase: board, inbox, automations, `/api/notify`,
  desktop and phone app) in proxy mode below `/hermes`. hermes-ui still runs standalone by default.
- Native apps ↔ box: Devices → Pair a device → **App** tab (or the Phone tab's QR for the phone app).
  The link carries `base=/hermes`; the app redeems at `/hermes/api/pair/redeem` (agentbox answers)
  and then talks to `/hermes/api/…` over iroh. Steps: `docs/vm-test.md` §8, §8b.
- Upgrade of an existing box: `docs/vm-test.md` §12. Verified with `e2e/upgrade/run.sh` (rc.3 box,
  foreign 1.2 GB Hermes home → rc.4: nothing overwritten, Hermes UI keeps its data).
- Fixed: #31 (SQLite temp dir under `ProtectSystem=strict`), #32 (a SOUL the user brought is never
  overwritten; a skipped SOUL step writes nothing), #34 (box-internal Hermes calls run with
  `--ignore-rules --max-turns 1 --source tool`, language-independent READY check). #33 and #35 are open.
- Box scripts: `HERMES_UI_NOTIFY_TOKEN` / `HERMES_UI_NOTIFY_URL` in `$HERMES_HOME/.env` (kept if present).

**Since rc.5 (2026-12-07, branch work, not released yet)**
- The Mac bootstrap is gone (ADR 0013): one Linux install for self-host and hosted.
- One version line: Paseo 0.19.1, Hermes v1.1.1 (commit checked at install), paseo-mcp 0.10.0,
  paseo-multi-account 1.1.3, hermes-paseo-bridge 0.3.3, agentbox-ui 0.41.0. paseo-mcp's Linux smoke test and
  the multi-account plugin pass against a real Paseo 0.19.1 daemon. Named Hermes profiles now get the
  paseo MCP server and their own bridge (`agentbox up` and on profile creation).
- Security fixes from the audit (fail-closed firewall, rate limits on the real peer, multi-line secret
  redaction, fsync'd writes, interrupted runs marked failed) and onboarding fixes (#33, #14, error states).
- Setup in the chat (ADR 0017, since changed): agentbox-ui leads through the steps, Ace only answers free
  text in between (`apps/agentbox/src/guide/`) through Hermes' API server on 127.0.0.1:8642. Untested with
  a real model so far; on a box, try it with a real Claude sign-in and tune `guide/prompt.md`.
- `bun run verify`: one command for agents and CI (`docs/agent-verify.md`).
- Cloud: plan (`docs/plan/cloud.md`), ADRs 0014 to 0016, `infra/` (OpenTofu: AWS control plane, Hetzner
  box firewall; `infra/check.sh` runs without any account).
- Box side cloud hooks (ADR 0016): `cloud.toml`, `agentbox up --claim-token`, cloud mode, box callback.
  See [docs/cloud-box.md](cloud-box.md). The edge is `apps/cloud-edge`, the relay all Cloud boxes use `apps/cloud-relay`.
- Still open from the audit: #9 (agents share the uid with the secrets, an agent can take over the
  owner), #5 (no release signatures). Both block a paid launch.
- Companion follow-ups: agentbox-ui's server pins `@getpaseo/client` 0.15.0 (daemon mode only; the box
  uses paseo-mcp), three stale agentbox-ui branches, newer Paseo versions
  exist (paseo-mcp and paseo-multi-account accept `>=0.19.0`), the box stays at 0.19.1 until it is tested.
- Hermes UI is now **Agentbox UI** (repo `agentbox-ui`, release 0.9.0: tarball `agentbox-ui-<v>.tgz`
  unpacking to `agentbox-ui/`, entry `bin/agentbox-ui.mjs`, `AGENTBOX_UI_*` variables with `HERMES_UI_*`
  as a fallback). The box pins it from the new repo (`scripts/pin-artifacts.ts`: `repo` next to the
  component `name`), writes `AGENTBOX_UI_*` into the unit and env file, adds `AGENTBOX_UI_NOTIFY_*` to
  `$HERMES_HOME/.env` and uses the new Pages path for pairing links. agentbox's own console is called
  **Agentbox Setup**. Box-side names stay (§9). Open: `bun scripts/pin-artifacts.ts` once
  agentbox-ui v0.9.0 is published.

## 5. Next steps

Work packages B to D of [docs/plan/cloud.md](plan/cloud.md) §8, in that order: box ready to be hosted
(#9, #8, shorter onboarding, #5/#6, cloud hooks, image bake, #16/#17), then the control plane
(`apps/cloud`: skeleton, auth, Hetzner provider with a fake, Stripe trial, edge, panel, release
pipeline), then launch (legal incl. the Claude Code terms question, ops, closed beta). The existing
issues map onto it: v0.1.0 #4 to #8, v0.2 #9 to #19, Cloud #20 to #24, Org #25 to #27 (after the MVP).

## 6. How the work was done (repeat this for big steps, e.g. the cloud plan #20)

1. **Research fan-out:** several agents in parallel, one file each (benchmark of the target setup,
   repo audit, UX/market research, runtime/infra design). Give every agent the fixed decisions above.
2. **Synthesis:** one agent writes a single decision-complete plan with a conflict table, work
   packages (repo, files, acceptance criteria, test commands), spikes with decided fallbacks, an
   end-to-end test script and an explicit out-of-scope list.
3. **Fact-check review:** a separate agent checks every version, flag and config key against real
   `--help` output, source code and releases, and fixes the plan in place. (The first draft of the v1
   plan had ~30 wrong facts; this step is not optional.)
4. **Implementation:** one lead coding agent works through the packages in dependency order with
   sub-agents, keeps a `STATUS.md` (done / in progress / blocked / decisions with a default), and
   writes a `HANDOFF.md` when it runs out of session.
5. Branch per repo, PR, merge when CI is green, pre-release tags; the release workflow builds and
   publishes on tag push.

## 7. Local test setup notes

- On an Apple Silicon Mac, systemd units do not start inside emulated amd64 containers. Use a native
  arm64 Ubuntu 24.04 systemd container for the full flow locally and the GitHub workflow
  "E2E install (x64)" for x64 (`gh workflow run e2e-install.yml --ref main`).
- Container recipe, local release build and the real-UI smoke test: see `e2e/vm/` and
  `e2e/video/README.md`.
- Upgrade E2E: build the new release into `<dir>/v<version>/` (`agentbox-linux-arm64`, `install.sh`
  with the version baked in, `SHA256SUMS`), then `e2e/upgrade/run.sh <dir>` (fresh container, previous
  release from GitHub, `fixture-home.py` makes the Hermes home large and foreign, `check.py` compares).
- Apps ↔ box: `BOX=https://127.0.0.1:<port> APP_DIST=<agentbox-ui>/desktop-app/dist-web E2E_PASSWORD=…
  EXPECT=<card title> bun e2e/vm/app-pairing.ts` (real iroh pairing of the app's web build).
- Build/test: `bun install && bun run verify` (everything an agent can check without a VM; see
  `docs/agent-verify.md`). `infra/check.sh` checks the OpenTofu code without cloud accounts.

## 8. Rules for anyone (or any agent) continuing

- Keep all repos generic: no personal or company names, accounts, paths or systems in code, docs or defaults.
- Knowledge goes into the repos (docs, ADRs, issues), not only into chat transcripts.
- Never commit secrets; never force-push `main`; no history rewriting.
- Hermes customisations live in plugins, skills and config, never in a Hermes fork.
- Reuse existing components before adding daemons (one iroh gateway, one device list).

## 9. Legacy identifiers

The app (now "Agentbox", component `agentbox-ui`) was called Hermes UI up to 0.8.0. The rename changed what people see (texts, docs, the
landing page), the repo (`MaxGierlachowski/agentbox-ui`), its Pages path
(`maxgierlachowski.github.io/agentbox-ui/`, GitHub does not redirect Pages), the release assets
(`agentbox-ui-<v>.tgz`, unpacked as `agentbox-ui/`, entry `bin/agentbox-ui.mjs`) and the variables the
box writes (`AGENTBOX_UI_*`). These names stay on purpose: they are state on installed boxes, and
renaming them would need a migration of units, env files, secrets and data for no visible gain.

| Identifier | Where |
|---|---|
| component id `hermes-ui` | `Artifact["name"]` in `packages/providers/src/host/components.ts`, `artifacts.json` `name`, service id in `apps/agentbox/src/system/service.ts`, helper unit id, `apps/web/lib/services.ts` |
| `agentbox-hermes-ui.service` | `packages/providers/src/host/units/`, `e2e/`, CI |
| `/opt/agentbox/vendor/hermes-ui/<version>/` | vendor path from the component id (`artifactDir` in `apps/agentbox/src/release.ts`); since 0.9.0 the tarball unpacks `agentbox-ui/` inside it |
| `/etc/agentbox/env/hermes-ui.env` | the unit's `EnvironmentFile` (secrets) |
| `/etc/agentbox/secrets/hermes-ui-notify`, `/etc/agentbox/secrets/paseo-mcp-hermes-ui` | the notify token and agentbox-ui's paseo-mcp token |
| paseo-mcp token id/label/origin `hermes-ui` | `paseo-mcp.managed.json`; the origin label of agents started through that token |
| `/var/lib/agentbox/hermes-ui` | agentbox-ui's data dir (board, inbox, media, SQLite temp dir) |
| `/hermes/*` | the Caddy route (and `base=/hermes` in pairing links); paired apps store it |
| `HERMES_UI_NOTIFY_TOKEN` / `HERMES_UI_NOTIFY_URL` in `$HERMES_HOME/.env` | written by boxes before the rename; kept for scripts that use them, next to the new `AGENTBOX_UI_NOTIFY_*` |

agentbox-ui ≥ 0.9.0 reads every `HERMES_UI_*` variable as a fallback for `AGENTBOX_UI_*`, and still ships
`bin/hermes-ui.mjs` as an alias. Its own list: `docs/legacy-identifiers.md` in the agentbox-ui repo.
"Hermes" on its own (Hermes Agent, its gateway, profiles, sessions, `HERMES_HOME`, hermes-paseo-bridge)
is not part of the rename.
