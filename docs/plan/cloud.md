# Agentbox Cloud: plan to a working MVP

Date: 2026-12-07 · Issue #20 · Decisions: ADR 0013 (Linux only), 0014 (control plane on AWS with
OpenTofu), 0015 (boxes on Hetzner), 0016 (pre-claim and edge identity).

## 1. Goal

One website with two paths:

- **Self-host:** read the docs, run `curl … | sudo sh` on your own Ubuntu 24.04 VM. Free, MIT, no
  account with us. Unchanged.
- **Hosted:** sign up, start a 7 day trial through Stripe (card required), create one or more boxes
  in a web panel, press **Open** and land in the box's onboarding. We run one Hetzner VM per box
  and bill VM cost plus a markup.

**MVP is done when** a stranger can, without talking to us: sign up on `<domain>`, start the trial,
create a box, open it about two minutes later in the browser, finish onboarding (connect AI,
role, first task in Agentbox UI), pair a phone, and the box is stopped at trial end if they do not
pay and keeps running if they do. Self-hosting still works exactly as before.

## 2. Decisions and defaults

| Topic | Decision |
|---|---|
| Box OS | Ubuntu 24.04 only, same install for self-host and hosted (ADR 0013) |
| Base infrastructure | AWS `eu-central-1`, ECS Fargate, RDS Postgres, ALB, Route 53, SES, S3 + CloudFront, all in OpenTofu under `infra/` (ADR 0014) |
| Box VMs | Hetzner Cloud, EU, created by the worker through the API, shared firewall from OpenTofu (ADR 0015) |
| Default box size | 4 vCPU / 8 GB / 80 GB x64; a 4 GB "lite" size later |
| Access to a box | `https://<slug>.box.<domain>` through the edge (iroh client of the box), plus paired devices over iroh directly |
| First access | pre-claimed by a claim token in cloud-init, no OTP, no certificate warning (ADR 0016) |
| Control plane code | this monorepo: `apps/cloud` (api, worker, edge roles), `apps/cloud-web` (panel, static export served by `api`), `packages/cloud-contract`, `packages/cloud-db` |
| Auth | email magic link (SES) and GitHub OAuth, session cookie from the Hono API |
| Billing | Stripe Checkout subscription, `trial_period_days: 7`, card required, one subscription item per box size with quantity = boxes, Customer Portal, webhooks into an idempotent event table |
| AI access (default for MVP) | the customer brings their own: Claude subscription sign-in or an Anthropic API key, in the box. No trial credits from us in the MVP. Decide #8 first so it is one sign-in, not two. |
| Data the control plane holds | account, billing state, box registry, health flags. Never box secrets, logs or content |

## 3. Architecture

```
            <domain> (CloudFront + S3): landing, self-host docs, pricing
                                │ "Start trial"
                                ▼
   browser ──TLS──► ALB ── app.<domain> ──► api (Hono, oRPC, panel, Stripe webhooks) ──► RDS
                     │                        ▲          │ jobs table
                     │                        │          ▼
                     │                  box callback   worker ──► Hetzner API (create, delete, snapshot)
                     │                        │                       │ cloud-init: claim token,
                     └─ *.box.<domain> ──► edge ══ iroh (QUIC, outbound from the box) ══► box VM
                                                                                     (agentbox, Hermes,
   phone / laptop ═══════════════ iroh, end to end ══════════════════════════════════► Paseo, Chrome…)
```

The box never accepts inbound connections. Both the edge and paired devices reach it through the
box's iroh gateway.

## 4. Box lifecycle

Box state (control plane, desired vs. observed, reconciled by the worker):

```
requested → provisioning → booting → converging → ready
                                            ↘ failed (retry ×3, then destroy and tell the user)
ready ⇄ stopped        ready → upgrading → ready        any → destroying → deleted
```

- **requested:** the customer has an active or trialing subscription and is under the box quota (3).
- **provisioning:** server created from the release snapshot (fallback: plain image plus `install.sh`),
  labels `agentbox-role=box`, `agentbox-box-id=<id>`. User data: the claim token, the control
  plane's public key, the edge's iroh endpoint id, the callback URL and token.
- **converging:** first-boot `agentbox up --claim-token … --trusted-device …` generates every per-box
  identity (secrets, iroh key, TLS, machine id) and calls back `{ version, healthy, endpoint_id }`.
- **ready:** the panel shows **Open**; until the box reports `onboarding_complete` it says
  "Finish setup".
- **stopped:** a Hetzner server is billed while off, so "stop" is for the customer's control, not
  for saving money; a later **pause** (snapshot, delete server, restore on start) is the cheap state.

Subscription state (from Stripe webhooks) drives boxes: `trialing` and `active` run; `past_due`
shows a banner for 7 days, then **suspended** (servers powered off, disks kept 30 days);
`canceled` keeps disks 30 days, then destroys them. A trial that ends without payment is canceled.

A **janitor** runs every 10 minutes: provider servers with the box label but no registry row are
deleted, registry rows whose server vanished go to `failed`.

## 5. Data model (Postgres, `packages/cloud-db`)

`users`, `sessions`, `customers` (Stripe customer id, trial used, card fingerprint, abuse flag),
`subscriptions` (Stripe id, status, trial end, period end), `boxes` (customer, name, slug, size,
location, state, desired state, provider server id, image, agentbox version, endpoint id,
onboarding complete, last seen), `box_events` (audit and support timeline), `jobs` (kind, box,
payload, run at, attempts, lock, last error), `images` (release, location, snapshot id),
`claim_tokens` (jti, box, expires, used), `stripe_events` (id, type, processed at). Orgs (#25, #26)
come later; boxes get a nullable `org_id` now.

## 6. Contracts between control plane and box

All four live in `packages/contract` (box side) and `packages/cloud-contract` and are versioned with
the binary.

1. **Cloud-init** (`#cloud-config`, written by the worker): writes `/etc/agentbox/cloud.toml`
   (`[cloud] enabled = true`, `[edge] public_key`, `endpoint_id`, `[callback] url`) and
   `/run/agentbox/claim.jwt`, then runs `agentbox up --claim-token /run/agentbox/claim.jwt
   --trusted-device <edge endpoint id>`. Nothing else secret is in user data.
2. **Claim token:** Ed25519 JWT, claims `iss`, `aud` = box id, `sub` = user id, `email`, `exp` ≤ 24 h,
   `jti`. Single use (the box records the `jti`, the control plane marks it used on callback).
3. **Edge identity:** header `X-Agentbox-Edge-Identity`, Ed25519 JWT, `aud` = box id, `sub` = user id,
   `exp` 60 s. Only on the iroh listener, only from the trusted edge device, only with the Caddy
   proxy secret.
4. **Box callback:** `POST https://app.<domain>/api/box/callback` with a per-box bearer token:
   `{ box_id, version, healthy, onboarding_complete, endpoint_id }`, every 5 minutes and on change.
   A box that is silent for 16 minutes shows "Not answering" with a restart, and its owner gets one
   email (not after an outage of the control plane).

## 7. Pricing, trial and abuse

- **Price:** Hetzner raised prices twice in 2026, so the price is set from the live price list right
  before launch with this rule: box cost (server, IPv4, snapshot) × 2, rounded to a clean number,
  plus Stripe fees. As a starting point about 29 EUR per box per month on CX-class servers, about
  49 EUR if only CPX-class is available. Terms carry a price change clause.
- **Trial:** 7 days, card required, one trial per card fingerprint, email and GitHub account, one
  box during the trial. Exposure is about 3 to 5 EUR of VM time per trial.
- **Abuse:** no inbound traffic and no outbound SMTP (Hetzner firewall), CPU and egress alerts with
  auto-stop during the trial, a global cap on concurrent trial boxes, disposable email domains
  blocked, an acceptable use policy and an abuse address. One Hetzner abuse report must never cost
  us the provider account, so suspension is one click in an admin view.

## 8. Work packages

Every package lands as one or more PRs with green `bun run verify`. Order is by dependency.

### A. Baseline (done in this branch)

- A1 Mac bootstrap removed, one version line: Paseo 0.19.1, Hermes v0.23.4 (commit pinned),
  paseo-mcp 0.8.1, paseo-multi-account 1.1.1, hermes-paseo-bridge 0.3.3 in every profile, hermes-ui 0.4.0.
- A2 Security fixes from the audit: fail-closed firewall, rate limits on the real peer, redaction of
  multi-line secrets, fsync'd atomic writes, interrupted runs marked failed.
- A3 Onboarding fixes: toolkit installs on the apply step, hand-off asks when something is pending
  (#33), the apply log survives a reload (#14), error states with retry on every console page.
- A4 `bun run verify` (one command for agents and CI), deterministic UI e2e on the static export.
- A5 This plan, ADRs 0013 to 0016, `infra/` with OpenTofu (validated, mocked plan test in CI).

### B. Box ready to be hosted (this repo, box side)

- B1 **#9 separate agent uid**: agents run as `agentbox-agent`, cannot read `/etc/agentbox`, the
  database, the age identity or the CLI token; metadata IP `169.254.169.254` blocked for that uid.
  Acceptance: e2e install job asserts that the agent uid cannot read any of these files.
- B2 **#8 one AI sign-in**: decide Claude subscription OAuth vs. API key for Hermes; the onboarding
  asks once and configures Claude Code and Hermes from it.
- B3 **Shorter path to the first task**: core wizard is AI → role → install and hand-off; SOUL,
  accounts, repos, profiles and browser logins move to a "Finish setup" checklist after hand-off.
- B4 **#5 minisign** signatures on releases; `install.sh` verifies them; **#6** promote to v0.1.0.
- B5 **Cloud hooks** (ADR 0016): `up --claim-token`, `--trusted-device`, `[cloud]` and `[edge]` in
  `config.toml`, edge identity verification in the server, box callback, cloud mode without
  `/setup` and LAN listener. Unit tests with fixed keys; the e2e install job runs a pre-claimed box.
- B6 **Image bake**: `agentbox up --bake` installs everything but generates no identity, plus a
  scrub step; a test boots two clones and asserts different secrets and endpoint ids. Memory
  limits per unit and a swap file.
- B7 **#16 update with health-gated rollback** and **#17 backups** (encrypted on the box).

### C. Control plane (`apps/cloud`, `packages/cloud-*`)

- C1 Skeleton: workspace, Drizzle schema and migrations, oRPC contract, Hono app with `/healthz`,
  Dockerfile (Bun, ARM64), dependency-cruiser rules (box code never imports cloud code and vice
  versa except the shared contracts).
- C2 Auth: magic link (SES, console transport in dev) and GitHub OAuth, sessions.
- C3 `BoxProvider` with `HetznerProvider` and `FakeProvider` (in memory, injectable failures); the
  reconciler, state machine, jobs table, janitor. Tests run the full lifecycle on the fake.
- C4 Billing: Checkout with trial, Portal, webhook handler with signature check and idempotency,
  subscription state driving boxes. Tests with `stripe-mock` and recorded webhook fixtures.
- C5 Edge role: wildcard host routing, iroh client to the box, signed identity header, WebSockets
  and long-lived streams (browser, Agentbox UI events).
- C6 Panel (`apps/cloud-web`, static export): boxes list, create, open, stop, start, delete,
  "Finish setup", billing link, account. Landing gets pricing and "Start trial".
- C7 Release pipeline: image to ECR, `tofu apply` per environment through the OIDC role,
  snapshot per agentbox release per Hetzner location.

### D. Launch

- D1 Legal: terms, privacy policy, DPA with Hetzner and AWS, imprint, EU VAT through Stripe Tax,
  and the open licence question in §10.
- D2 Ops: alarms (API errors, stuck jobs, failed boxes, provider inventory drift), status page,
  runbooks (abuse, stuck provisioning, restore), admin view (suspend, impersonate panel read-only).
- D3 Closed beta with 10 to 20 users, measure real RAM, CPU and cost per box, then set the price.

## 9. Testing (built for agents)

- Everything in A to C must be verifiable in a container without accounts: `bun run verify`.
- `infra/check.sh`: `tofu validate` and a plan of a whole environment against mocked providers.
- Control plane: `FakeProvider` for VMs, `stripe-mock` plus signed webhook fixtures, injected clock
  and id generators, Postgres in a container (or PGlite) for tests.
- Box side: unit tests for claim and edge tokens with fixed keys; the existing x64 e2e install job
  extended with a pre-claimed boot and the agent-uid checks.
- One real end-to-end run on staging per release: create a box on Hetzner, open it through the edge,
  destroy it (nightly once C7 exists).

## 10. Risks and open items

1. **Claude Code terms (open, blocks paid launch).** Claude Code is proprietary. Running it on our
   VMs with the customer's own subscription, and switching several accounts
   (paseo-multi-account), must be checked against Anthropic's terms. Paseo is Apache-2.0, Hermes MIT,
   KasmVNC GPL-2.0 (run unmodified as a service), Caddy Apache-2.0, iroh MIT/Apache-2.0. Add
   `THIRD_PARTY_NOTICES` to the box.
2. **#9 before any paying customer:** today an agent can read the box's secrets and take over the
   owner account.
3. **Hetzner capacity and prices:** provider interface, price rule in §7, second provider when needed.
4. **Edge key:** it can impersonate any user towards any box; SSM only, 60 s tokens, per-box
   audience, rotation with two published keys.
5. **Browser logins from data center IPs** may be challenged by Google or GitHub; document it.
6. **Support load:** many third-party logins per box; narrow support promise in the beta.

## 11. Out of scope for the MVP

Organisations and shared profiles (#25, #26), own iroh relays (#24, default relays are fine),
pause state, a second VM provider, trial AI credits, arm64 boxes, US regions, native apps (#27).
