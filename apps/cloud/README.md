# apps/cloud: the hosted control plane

One binary, one role per process (ADR 0014, [cloud.md](../../docs/plan/cloud.md),
[cloud-build.md](../../docs/plan/cloud-build.md)). The container command picks the role, as
`infra/modules/control-plane` runs it:

| Role | Does | Port 8080 |
|---|---|---|
| `api` | the panel at `/`, its API (oRPC, `packages/cloud-contract`) on `/api/rpc`, box callback `POST /api/box/callback` | `/healthz` + panel + API |
| `worker` | job queue: box reconciler (state machine, cloud.md §4) and the janitor every 10 min | `/healthz` only |
| `edge` | stub until C5: `/healthz`, 503 otherwise | `/healthz` |
| `dev` | `api` + `worker` in one process, PGlite, fake provider, fake boxes that report back | 8787 |

## Code

- `src/main.ts` role dispatch, `src/config.ts` environment (zod), `src/log.ts` JSON lines.
- `src/boxes/` lifecycle: `state.ts` (transitions, `failBox`), `reconcile.ts` (one step per job
  run), `provision.ts` (image, claim token, callback token, user data), `callback.ts`,
  `janitor.ts`, `service.ts` (what the panel may do, quota, `canRunBoxes`).
- `src/jobs.ts` the queue (`FOR UPDATE SKIP LOCKED`, leases, backoff, one row per key),
  `src/worker.ts` the loop.
- `src/provider/` `BoxProvider` with `HetznerProvider` (REST via fetch) and `FakeProvider`.
- `src/api/` Hono app, oRPC router, sessions (sign-in flows are C2).
- `src/panel.ts` serves the panel's static export: embedded in the binary, from
  `apps/cloud-web/out` when run from source, or `CLOUD_PANEL_ROOT`.
- Schema and migrations: `packages/cloud-db`. Box contracts: `packages/box-cloud`.

Desired state (`running`, `stopped`, `deleted`) is what the customer asked for; `state` is what
the worker observed. The api only changes the desired state and enqueues `reconcile:<box id>`.

## Panel (`apps/cloud-web`)

Next.js static export (no route handlers, server actions, `proxy.ts`, cookies or dynamic segments),
built with `@workspace/ui`, talking to the api only through `packages/cloud-contract` (TanStack
Query, nuqs for search params). It may import only `@workspace/cloud-contract` and `@workspace/ui`
(dependency-cruiser). `scripts/compile.ts` builds it and embeds it (`--skip-web` reuses `out/`).

| Page | Does |
|---|---|
| `/sign-in/` | "Continue with GitHub" (`GET /api/auth/github/start`) or a magic link (`auth.requestLink`); `?error=` shows a failed link |
| `/check-email/?email=` | after the link request |
| `/` | boxes: state badge, setup progress (polls every 2 s while a box changes), create dialog (name, location, size), Open (`boxes.open`, then the box behind the edge), Stop, Start, Delete with confirmation, "Finish setup" until onboarding is complete, a trial callout without subscription |
| `/billing/` | subscription status, trial end, boxes used; "Start 7-day trial" (`billing.checkout`) or "Manage billing" (`billing.portal`), both redirect to Stripe |
| `/account/` | email, sign out |

Every signed-in page shows a banner for `past_due`, `suspended` and `canceled` with the way out
(Portal or Checkout). `auth.requestLink`, `billing.checkout` and `billing.portal` answer 501 until
C2 and C4 implement them.

```sh
bun run --cwd apps/cloud-web build && bun run --cwd apps/cloud dev   # panel on http://localhost:8787
bun run --cwd apps/cloud dev & bun run --cwd apps/cloud-web dev      # with HMR on :3300 (/api → :8787)
bun run --cwd e2e test:cloud                                         # Playwright against the dev role
```

Open http://localhost:8787/api/dev/login to sign in as the dev user.

## Environment

Set by `infra/modules/control-plane` and `infra/modules/stack`:
`AGENTBOX_ENV` (required: `dev`, `test`, `staging`, `prod`), `PORT`, `APP_URL`, `BOX_DOMAIN`,
`DATABASE_HOST|PORT|NAME|USER|PASSWORD` (`DATABASE_SSLMODE`, default `require`), `HCLOUD_TOKEN`,
`HCLOUD_FIREWALL_ID`, `HCLOUD_BOX_LABELS` (JSON), `HCLOUD_DEFAULT_SIZES` (server types for the
standard size, first available wins), `CLAIM_SIGNING_KEY`, `EDGE_SIGNING_KEY`, `EDGE_ENDPOINT_ID`,
`BOX_CALLBACK_SECRET`; read later by auth, billing and edge: `SESSION_SECRET`, `MAIL_FROM`,
`GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`,
`EDGE_IROH_KEY`. SSM placeholders (`unset`) count as missing; a role that misses what it needs
logs `config.missing` and exits 1.

Own knobs: `AGENTBOX_RELEASE` (snapshot release in `images`; unset: `ubuntu-24.04` plus the
installer), `AGENTBOX_INSTALL_URL`, `BOX_PROVIDER` (`hetzner`|`fake`), `PGLITE_DIR`, `LOG_LEVEL`.

Logs are JSON lines `{ time, level, role, event, … }`; secret-looking fields are redacted. Box
failures log `level: "error", event: "box.failed", box_id`.

## Develop and test

```sh
bun run --cwd apps/cloud dev     # http://localhost:8787/api/dev/login signs you in as a dev user
bun run --cwd apps/cloud test    # lifecycle on the fake provider, PGlite, injected clock
CLOUD_TEST_DATABASE_URL=postgres://…/throwaway bun run --cwd apps/cloud test   # real Postgres
bun run --cwd apps/cloud compile [--target linux-arm64]
docker buildx build --platform linux/arm64 -f apps/cloud/Dockerfile .   # from the repo root
```

The dev data lives in `apps/cloud/.data/` (delete it to start over). Fake servers do not survive a
restart, so the janitor fails and re-provisions boxes from an earlier run. The `dev` role needs
the sources (PGlite is not in the binary). After changing `packages/cloud-db/src/schema.ts` run
`bun run --cwd packages/cloud-db db:generate`.
