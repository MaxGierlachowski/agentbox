# apps/cloud: the hosted control plane

One binary, one role per process (ADR 0014, [cloud.md](../../docs/plan/cloud.md),
[cloud-build.md](../../docs/plan/cloud-build.md)). The container command picks the role, as
`infra/modules/control-plane` runs it:

| Role | Does | Port 8080 |
|---|---|---|
| `api` | panel API (oRPC, `packages/cloud-contract`) on `/api/rpc`, box callback `POST /api/box/callback` | `/healthz` + API |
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
- Schema and migrations: `packages/cloud-db`. Box contracts: `packages/box-cloud`.

Desired state (`running`, `stopped`, `deleted`) is what the customer asked for; `state` is what
the worker observed. The api only changes the desired state and enqueues `reconcile:<box id>`.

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
