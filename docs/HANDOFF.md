# Handoff: how to continue Agentbox

Everything needed to pick up Agentbox on any machine, by a human or by an AI agent. Read this first,
then `AGENTS.md` (code rules), [docs/plan/cloud.md](plan/cloud.md) (the plan to the hosted MVP) and the
pinned [Roadmap issue #28](https://github.com/MaxGierlachowski/agentbox/issues/28).

Last updated: 2026-12-07 · Current release: **v0.1.0-rc.5** (pre-release) · Cloud plan: [docs/plan/cloud.md](plan/cloud.md)

---

## 1. Product goal (owner's brief)

- A user only needs a VM. Either they set it up themselves (`curl … | sudo sh`, then `agentbox up`)
  or they use the hosted cloud version (later: signup, 7-day free trial, we start the VM).
- They open one URL, enter a one-time code from the console, and go through a short guided
  onboarding. They should never notice the individual open-source projects underneath.
- **Two separate UIs:**
  1. **Agentbox UI** (served by the agentbox binary): only setup, extension and overview of the box:
     what is installed, which capabilities it has, what it can access.
  2. **Hermes UI**: the daily workspace once the box is set up. Hosted and connected automatically;
     phone and laptop pair over iroh.
- **Stack, installed and wired automatically:** Paseo (+ paseo-multi-account, paseo-mcp),
  Hermes agent (+ hermes-paseo-bridge plugin), Hermes UI, a streamed Chrome for site logins.
- **Removed for good:** Plane, MetaMCP, CloudCLI, Tailscale. **Remote access only via iroh.**
- **Onboarding with the least possible manual work**, aiming at "first task sent" as fast as possible:
  connect AI → pick a role (developer, manager, …) → skills and MCPs preconfigured for that role,
  extendable through autocomplete over a large library (no repo browsing, no uploads) → pre-filled
  Hermes SOUL files → CLIs (gh, glab, …) with guided auth → SSH keys and repos → AI-drafted agent
  profiles → site logins in the streamed Chrome → hand-off into Hermes UI with the first task prefilled.
- **Benchmark for v1:** a power user's local agent setup (orchestrator agent delegating to Paseo coding
  agents, logged-in Chrome for agents, mail via MCP, cron routines, specialist bot profiles,
  multi-account switching, phone access) must work on a clean Ubuntu 24.04 VM after the CLI and
  the onboarding.
- **Later:** organisations. A manager builds e.g. a finance profile (skills, MCPs, knowledge) and
  shares it; boxes of the org get it automatically.
- Landing page / GitHub Pages names every involved open-source project and how they fit together.

## 2. Repositories

| Repo | Role | Release |
|---|---|---|
| [agentbox](https://github.com/MaxGierlachowski/agentbox) | Installer, config UI, onboarding, catalog, iroh gateway, `agentbox connect`, and (planned) the cloud control plane and `infra/` | v0.1.0-rc.5 |
| [hermes-ui](https://github.com/MaxGierlachowski/hermes-ui) | Workspace UI (Kanban, chat, inbox + automations, PWA, desktop and phone app, iroh pairing). The box pins a `main` release | v0.4.0 |
| [paseo-mcp](https://github.com/MaxGierlachowski/paseo-mcp) | MCP server: orchestrator agents start/steer Paseo agents | v0.8.1 |
| [paseo-multi-account](https://github.com/MaxGierlachowski/paseo-multi-account) | Paseo plugin: several Claude accounts | v1.1.1 |
| [hermes-paseo-bridge](https://github.com/MaxGierlachowski/hermes-paseo-bridge) | Hermes plugin: Paseo agent events continue the Hermes session that started them (one per profile) | v0.3.3 |
| [hermes-agent](https://github.com/MaxGierlachowski/hermes-agent) | Fork, reference only. Agentbox installs **pinned upstream** NousResearch Hermes (v0.23.4) | – |

The versions above are what the box installs (main of agentbox). Pins: `packages/providers/src/host/components.ts`
(Paseo 0.19.1, Hermes, CLIs) and `apps/agentbox/src/host/artifacts.json` (`bun scripts/pin-artifacts.ts`).

## 3. Where the knowledge lives

- `docs/plan/00-master-plan.md`: decision-complete v1 plan (architecture, conflicts C1–C19,
  work packages, spikes, risks, out of scope §18, cloud design hooks §19).
- `docs/plan/01–05`: research behind the plan (benchmark, repo audit, UX + catalog research,
  browser + runtime, fact-check review). `docs/plan/v1-interfaces.md`: contracts between repos and pins.
- `docs/adr/0008–0012`: the v1 decisions (stack, one iroh gateway + device registry, OTP/LAN first
  access, native workloads without containers, catalog sources). 0004–0007 are superseded.
- `docs/spikes/`: results of spikes S1–S9 (all passed; S7 phone stream deferred).
- `docs/vm-test.md`: step-by-step acceptance test on a clean Proxmox VM.
- `docs/release-notes.md`, GitHub Releases: what each rc contains.
- `e2e/video/`: re-record the setup video for any release (`record.sh`).
- GitHub issues + milestones: everything still to do (see §5).

## 4. State (2026-12-07)

**Done and verified**
- All v1 work merged to `main` in all five repos; Pages live with the landing page and the installer:
  `curl -fsSL https://maxgierlachowski.github.io/agentbox/install.sh | sudo AGENTBOX_UP=1 sh`
- Clean Ubuntu 24.04 (arm64 systemd container and x64 GitHub Actions VMs): install → 9/9 services
  healthy in ~3 min, idempotent re-run, OTP claim, all 9 onboarding steps through the real UI, real
  catalog + live MCP Registry search, Claude sign-in link and GitHub device code shown, streamed
  Chrome, toolkit install, hand-off into Hermes UI with the first task prefilled, laptop paired over iroh.
- Setup video (3:13) and a short cut (1:16) recorded from the public one-liner.
- Hermes UI plays video attachments (`MEDIA:` mp4/webm/mov with range requests) since 0.3.1.

**Not yet verified (needs real accounts)**
- Completing real Claude / GitHub / GitLab / Google logins, a Paseo agent run on a real account,
  bridge follow-up into the Hermes session, phone pairing. → issue #4.

**Known limitations in v1**
- Agents (`agentbox-agent`) can still use the Docker CLI if the owner installs it (root-equivalent), reach
  the iroh admin API on 127.0.0.1:8090 and read Hermes UI's own edge secret (ADR 0019).
- One active Claude account for all agents (#10).
- Releases are signed with minisign (#5, ADR 0020) once the owner sets the key
  (`bun scripts/release-key.ts`); until then the installer checks the sha256 only.

**Decisions taken by default (change if you disagree)**
1. No own domain yet: installer and landing on GitHub Pages; base URL is one constant
   (`AGENTBOX_BASE_URL` in `install.sh` and `apps/agentbox/src/release.ts`).
2. paseo-mcp ships as GitHub Release tarballs (the npm name `paseo-mcp` belongs to someone else).
3. Paseo pinned to 0.17.x; Hermes to upstream v0.23.3 (never `canary`/`rc` tags).
4. One AI sign-in (#8, ADR 0018): Hermes borrows the default Claude account's Claude Code login
   (`CLAUDE_CONFIG_DIR` in its `.env`); one Anthropic API key also serves both. No Hermes sign-in of
   its own any more.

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
- One version line: Paseo 0.19.1, Hermes v0.23.4 (commit checked at install), paseo-mcp 0.8.1,
  paseo-multi-account 1.1.1, hermes-paseo-bridge 0.3.3, hermes-ui 0.4.0. paseo-mcp's Linux smoke test and
  the multi-account plugin pass against a real Paseo 0.19.1 daemon. Named Hermes profiles now get the
  paseo MCP server and their own bridge (`agentbox up` and on profile creation).
- Security fixes from the audit (fail-closed firewall, rate limits on the real peer, multi-line secret
  redaction, fsync'd writes, interrupted runs marked failed) and onboarding fixes (#33, #14, error states).
- Setup with Hermes (ADR 0017): after Connect AI, a chat in the config UI where Hermes leads through the
  rest and opens the step screens inline (`apps/agentbox/src/guide/`, `apps/web/app/onboarding/guide.tsx`).
  It talks to Hermes' API server on 127.0.0.1:8642. Untested with a real model so far: the mock scripts
  Hermes; on a box, try it with a real Claude sign-in and tune `guide/prompt.md`.
- `bun run verify`: one command for agents and CI (`docs/agent-verify.md`).
- Cloud: plan (`docs/plan/cloud.md`), build plan and status per package (`docs/plan/cloud-build.md`),
  ADRs 0014 to 0016, `infra/` (OpenTofu: AWS control plane, Hetzner box firewall, alarms;
  `infra/check.sh` runs without any account). The hosted variant is built end to end without real
  accounts: `apps/cloud` (api, worker, edge; Postgres; Hetzner and fake providers; magic link and
  GitHub sign-in; Stripe trial and billing; edge over iroh; admin procedures, trial guard, cleanup),
  `apps/cloud-web` (the panel, served by the api), `packages/box-cloud` (what box and cloud share),
  deploy and image workflows (off until `CLOUD_DEPLOY_ENABLED`), runbooks in `docs/runbooks/cloud.md`.
  `apps/cloud/e2e/hosted.ts` (`e2e-hosted.yml`) walks sign-up to "Open" with a real box on a runner.
- Agents run as `agentbox-agent` (#9, ADR 0019): no access to the DB, age store, CLI token or
  `/etc/agentbox`; metadata blocked for that uid; `agentbox api` from agents uses a scoped token
  (`AGENT_PROCEDURES`). The server reaches the agent's home only through `agentFs`/`agentExec`
  (`apps/agentbox/src/agent.ts`, sudo as the agent); use them for anything new there.
  `agentbox uninstall [--purge]` (#15). VM check: `e2e/vm/isolation.sh` (install job and acceptance).
- Nightly encrypted backups on the box (#17, ADR 0023): `agentbox backup [--now]`, `agentbox restore`,
  `agentbox-backup.timer`; code in `apps/agentbox/src/backup/`. Off-box upload is a seam only
  (`BackupUploader`).
- #5 release signatures (ADR 0020): the workflow signs `SHA256SUMS` (minisign format, no tool needed),
  `install.sh` verifies with openssl. Owner step: `bun scripts/release-key.ts --write`, secret
  `MINISIGN_SECRET_KEY`; tag builds fail without it.
- #16 `agentbox update` (ADR 0021): signed, health-gated, rolls back binary and database; nightly
  timer on hosted boxes, `--auto on` for self-hosters. e2e: `update` job in `e2e-install.yml`.
- B6 image bake (ADR 0022): `agentbox up --bake` then snapshot; memory limits per unit and a swap
  file on every box. e2e: `bake` job in `e2e-install.yml` (two clones from one baked container).
- Companion follow-ups: hermes-ui's server pins `@getpaseo/client` 0.15.0 (daemon mode only; the box
  uses paseo-mcp), three stale hermes-ui branches, Paseo 0.20 exists but paseo-mcp and
  paseo-multi-account require `<0.20.0`.

## 5. Next steps

Every package of `docs/plan/cloud-build.md` is built; what is left needs the owner (the "Only the
owner" list there):

1. Release key (`bun scripts/release-key.ts --write`, secret `MINISIGN_SECRET_KEY`), then a signed
   release (rc.6). Until then tag builds fail on purpose and `agentbox update` refuses.
2. Accounts: AWS (`infra/bootstrap`), domain, Hetzner project and token, Stripe (price, webhook,
   Portal), SES out of the sandbox, GitHub OAuth app. Then `infra/README.md` from step 3, the GitHub
   environment variables, `CLOUD_DEPLOY_ENABLED=true`, and `box-image.yml` for the release.
3. #4: one run with real Claude, GitHub and Google accounts on a box (also tunes the setup chat).
4. Legal (terms, privacy, DPA, imprint, VAT, the Claude Code terms question), then the closed beta:
   measure RAM, CPU and cost per box, calibrate `TRIAL_CPU_LIMIT`/`TRIAL_EGRESS_LIMIT_MBPS`, set
   the price.

Org features (#25 to #27) come after the MVP.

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
  with the version baked in, `SHA256SUMS`, and `SHA256SUMS.minisig` when signed with a throwaway key
  from `bun scripts/release-key.ts --out <tmp>`, whose public key goes in `AGENTBOX_TEST_RELEASE_KEY`),
  then `e2e/upgrade/run.sh <dir>` (fresh container, previous
  release from GitHub, `fixture-home.py` makes the Hermes home large and foreign, `check.py` compares).
- Apps ↔ box: `BOX=https://127.0.0.1:<port> APP_DIST=<hermes-ui>/desktop-app/dist-web E2E_PASSWORD=…
  EXPECT=<card title> bun e2e/vm/app-pairing.ts` (real iroh pairing of the app's web build).
- Build/test: `bun install && bun run verify` (everything an agent can check without a VM; see
  `docs/agent-verify.md`). `infra/check.sh` checks the OpenTofu code without cloud accounts.

## 8. Rules for anyone (or any agent) continuing

- Keep all repos generic: no personal or company names, accounts, paths or systems in code, docs or defaults.
- Knowledge goes into the repos (docs, ADRs, issues), not only into chat transcripts.
- Never commit secrets; never force-push `main`; no history rewriting.
- Hermes customisations live in plugins, skills and config, never in a Hermes fork.
- Reuse existing components before adding daemons (one iroh gateway, one device list).
