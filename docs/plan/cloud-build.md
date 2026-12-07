# Agentbox Cloud: build plan

Date: 2026-12-07 · Builds [cloud.md](cloud.md) (the what and why) · ADRs 0013 to 0017

This is the order in which the hosted MVP gets built, what each step delivers, how it is tested
without accounts, and what only the owner can do. Status lives in the table at the end and in the
issues.

## 1. Principles

- Everything runs and is tested in a container without any account: Hetzner, Stripe, SES and AWS
  sit behind interfaces with fakes. `bun run verify` covers the control plane like the box.
- Box and control plane share only one small package, `packages/box-cloud`: the claim token, the
  edge identity token, the callback payload and the cloud config format. Box code never imports
  cloud code and the other way round (dependency-cruiser rule).
- Self-host stays exactly as it is. Every box change is behind `[cloud] enabled = true`.
- No new daemon on the box. The edge reuses the iroh client of `agentbox connect`.

## 2. Stack of the control plane

| Part | Choice |
|---|---|
| Runtime and HTTP | Bun, Hono, oRPC (`packages/cloud-contract`), like the box |
| Database | Postgres through Drizzle (`packages/cloud-db`), `drizzle-orm/bun-sql` in production, PGlite in tests and dev, one schema and one migration set |
| Jobs | `jobs` table, `FOR UPDATE SKIP LOCKED`, retries with backoff, injected clock |
| Tokens | Ed25519 JWTs with WebCrypto (no JWT library), in `packages/box-cloud` |
| Auth | email magic link (hashed single-use tokens, 15 min) and GitHub OAuth; sessions in Postgres, `HttpOnly` cookie on `app.<domain>` |
| Mail | `Mailer` interface: console in dev and tests, SES in AWS |
| Billing | Stripe SDK behind a `Billing` interface (Checkout with a 7 day trial, Portal, webhook signature check); a fake for tests, real signed fixtures for the webhook handler |
| VMs | `BoxProvider` interface: `HetznerProvider` (REST through `fetch`) and `FakeProvider` (in memory, injectable failures) |
| Edge | Bun server on `*.box.<domain>`: host to box, per box an iroh client (`iroh-fetch`) with the edge's persistent key, HTTP and WebSockets like `agentbox connect` |
| Panel | `apps/cloud-web`, Next.js static export with `@workspace/ui`, served by the api role |
| One image, three roles | `apps/cloud` built to one binary; the container command is `api`, `worker` or `edge` (as `infra/modules/control-plane` expects) |

### How a browser reaches a box through the edge

1. `https://<slug>.box.<domain>/` without the edge cookie → redirect to
   `https://app.<domain>/api/edge/authorize?box=<slug>`.
2. The api checks the session and that the user owns the box, then redirects back to
   `https://<slug>.box.<domain>/__edge/callback?code=<signed, 60 s, single use>`.
3. The edge sets its own host-only cookie for that box (8 h) and redirects to the original path.
4. For every request the edge strips its cookie, adds `X-Agentbox-Edge-Identity` (Ed25519 JWT,
   `aud` = box id, `sub` = user id, 60 s) and forwards over iroh. The box verifies it (ADR 0016)
   and sets its own normal session.

The cloud session cookie never reaches a box, and a box can never read another box's cookie.

## 3. Work

Work packages from cloud.md §8. "Owner" marks what needs the owner's accounts or decisions.

### Wave 1: self-host finished, box ready for the cloud

| # | Package | Delivers | Tested by |
|---|---|---|---|
| 1 | Merge to `main` | PR #41 with all branch work | CI, e2e install |
| 2 | #8 one AI sign-in | one Claude sign-in configures Claude Code and Hermes (or one API key for both) | unit, UI e2e, mock flows |
| 3 | #9 agent uid | agents run as `agentbox-agent`; no read access to `/etc/agentbox`, the database, the age identity, the CLI token; metadata IP blocked for that uid | e2e install job asserts each file is unreadable |
| 4 | B5 cloud hooks | `packages/box-cloud`; `agentbox up --claim-token --trusted-device`; `cloud.toml`; edge identity in the server; callback reporter; cloud mode without `/setup` and LAN listener | unit with fixed keys; e2e install job boots a pre-claimed box |
| 5 | #15 uninstall | `agentbox uninstall` (keeps data unless `--purge`) | e2e install job |

### Wave 2: control plane

| # | Package | Delivers | Tested by |
|---|---|---|---|
| 6 | C1 skeleton | `apps/cloud` (roles), `packages/cloud-db` (schema, migrations), `packages/cloud-contract`, `/healthz`, Dockerfile, boundary rules | unit, `docker build` in CI |
| 7 | C3 lifecycle | `BoxProvider`, Hetzner and fake, cloud-init writer, reconciler and state machine, jobs, janitor, box callback endpoint | the full lifecycle on the fake, failure injection |
| 8 | C2 auth | magic link, GitHub OAuth, sessions, edge authorize | unit, api tests |
| 9 | C4 billing | Checkout with trial, Portal, webhooks (idempotent), subscription state drives boxes, trial abuse rules | signed webhook fixtures, fake billing |
| 10 | C5 edge | host routing, edge cookie, identity header, HTTP and WebSockets over iroh | unit with a fake box over a local transport; integration with a real box in the e2e job |
| 11 | C6 panel | sign-in, boxes (create, open, stop, start, delete, "Finish setup"), billing, account; landing gets pricing and "Start trial" | Playwright against the api with fakes |

### Wave 3: operations and release

| # | Package | Delivers | Tested by |
|---|---|---|---|
| 12 | B6 image bake | `agentbox up --bake` plus scrub; identity on first boot | e2e job boots two clones, asserts different secrets and endpoint ids |
| 13 | B7 #16 update, #17 backups | health-gated self-update with rollback; nightly encrypted backups on the box | e2e upgrade job, unit |
| 14 | #5 signatures | minisign signatures in the release workflow, verified by `install.sh` and self-update | unit, e2e install against a signed local release |
| 15 | C7 pipeline | image to ECR, `tofu apply` per environment through OIDC, snapshot per release and location | `infra/check.sh`, workflow lint |
| 16 | D2 ops | CloudWatch alarms, admin view (suspend, read-only), runbooks, `THIRD_PARTY_NOTICES` | `infra/check.sh`, api tests |
| 17 | Local hosted e2e | api, worker and edge with the fake provider and a box container, from sign-up to "Open" | one script, also in CI |

### Only the owner

- Accounts: AWS (then `infra/bootstrap`), domain, Hetzner project and token, Stripe account,
  SES out of sandbox, GitHub OAuth app.
- The minisign key pair (`scripts/release-key.ts` prints the steps; the secret key goes only into a
  GitHub Actions secret and the owner's password manager).
- #4: one run with real Claude, GitHub and Google accounts.
- D1 legal (terms, privacy, DPA, imprint, VAT) and the Claude Code terms question (cloud.md §10).
- D3 closed beta and the final price.

## 4. Status

VM and hosted e2e on 2026-12-07: "E2E install (x64)" run 47940693791 (jobs install, cloud,
update, bake) and "E2E hosted (x64)" run 47941814706 passed; `bun run verify` passes.

| # | Package | Status |
|---|---|---|
| 1 | Merge to `main` | done (PR #41) |
| 2 | #8 one AI sign-in | done (ADR 0018); a real account confirms it on a box (#4) |
| 3 | #9 agent uid | done (ADR 0019); unit tests and a partial container run pass, the e2e install job (`e2e/vm/isolation.sh`) still has to run |
| 4a | `packages/box-cloud` (tokens, cloud.toml, user data) | done |
| 4 | B5 cloud hooks on the box | done: unit tests; the `cloud` job in `e2e-install.yml` awaits its first run |
| 5 | #15 uninstall | done; e2e install job (uninstall, reinstall over kept data, `--purge`) still has to run |
| 6 | C1 skeleton | done: `apps/cloud` (roles `api`, `worker`, `edge`, `dev`), `packages/cloud-db` (schema, migrations, Bun SQL or PGlite), `packages/cloud-contract`, Dockerfile (ARM64, distroless, non-root); CI runs the tests on Postgres and builds the image |
| 7 | C3 lifecycle | done: `BoxProvider` (Hetzner, fake), jobs table and worker, reconciler with retry ×3, janitor, box callback, quota with the `canRunBoxes` seam for billing |
| 10 | C5 edge | done: host routing, login hop (`/api/edge/authorize`, single-use codes in `edge_codes`, a `__Host-` cookie per box), identity header, HTTP, SSE and WebSockets over iroh behind `BoxTransport` (tests: a local stand-in box), `cloud keys`; the ARM64 binary embeds the iroh addon (CI checks it in the image); a real box behind the edge is package 17 |
| 8 | C2 auth | done: magic link (hashed single-use tokens, 15 min, rate limits per address and IP, SES or console `Mailer`), GitHub OAuth with state and PKCE (link by GitHub id or verified email), sessions, return to `next` after sign-in; disposable domains blocked |
| 9 | C4 billing | done: Stripe Checkout with a 7 day card-required trial, Portal, signed and idempotent webhooks, subscription state drives boxes (past_due grace 7 days, suspended/canceled stop, deleted after 30 days), quantity = boxes, one trial per card, mailbox and GitHub account, global trial box cap; tested with real Stripe signatures and fixtures in the API's shapes on fake billing |
| 11 | C6 panel | done: `apps/cloud-web` (sign-in with GitHub or magic link and `next`, link confirmation page, boxes with setup progress and create, open, stop, start, delete, "Finish setup", billing with Checkout and Portal, account, billing banners) served by the api role; landing gets the hosted offer and "Start trial" when `HOSTED_APP_URL` is set; Playwright against the dev role in `bun run verify` |
| 12 | B6 image bake | done (ADR 0022): `agentbox up --bake` (install only, then `scrub.sh`: agentbox state and identity, machine-id, cloud-init, SSH host keys, logs, apt lists, caches, history); first boot reruns KasmVNC and swap and makes every identity. Memory limits per unit (percent of RAM, sized for 8 GB) and a swap file. The `bake` job in `e2e-install.yml` (two containers committed from one baked container) awaits its first run; SSH host key renewal needs a real server with cloud-init |
| 13a | B7 #16 update | done (ADR 0021): `agentbox update [--version] [--check] [--auto on\|off]`, signature and sha256 checked, database copy, the new binary's `up`, health gate (units, `/healthz`, the config server runs the new binary, stable for 15 s), rollback to the previous binary and the copy; daily `agentbox-update.timer`, on for hosted boxes. Unit tests with fakes; the `update` job in `e2e-install.yml` (next release, broken release, replayed signature) awaits its first run. #17 backups: separate package |
| 14 | #5 signatures | done (ADR 0020): `SHA256SUMS.minisig` from the release workflow (Bun, no minisign tool), `install.sh` verifies with openssl, tag builds fail without `MINISIGN_SECRET_KEY`; the e2e jobs sign with a throwaway key. Owner: generate the key (`bun scripts/release-key.ts --write`) and set the secret |
| 15 | C7 pipeline | done: `cloud-deploy.yml` (arm64 image to ECR, `tofu apply`, staging on `main`, prod by hand, OIDC), `box-image.yml` and `cloud bake` (snapshot per release, found by labels); both off until `CLOUD_DEPLOY_ENABLED`; a first real run needs the owner's accounts |
| 16 | D2 ops | done: alarms (errors, failed boxes, unhealthy targets, 5xx) to SNS, `admin.*` procedures for operators in `ADMIN_EMAILS` (find, timeline, suspend with a logged reason), daily cleanup of expired rows, trial guard (CPU or egress above the limits for an hour stops a trial box, alarm), `docs/runbooks/cloud.md`, `THIRD_PARTY_NOTICES.md`; the admin page in the panel |
| 17 | Local hosted e2e | done: `apps/cloud/e2e/hosted.ts` and `e2e-hosted.yml`; api, worker and edge on Postgres, the runner as the box (`BOX_PROVIDER=local`), mail link, fake Checkout, create, first report, open through the edge over iroh |
| 13b | B7 #17 backups | done (ADR 0023): `agentbox backup [--now]`, `agentbox restore`, nightly timer, 7 daily + 4 weekly, age to the box key plus optional owner keys, status in Settings and doctor; unit tests (selection, rotation, encrypted round trip); the backup/restore step of the e2e install job still has to run. Off-box upload: seam only. #16 self-update is the other half |
