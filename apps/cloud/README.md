# apps/cloud: the hosted control plane

One binary, one role per process (ADR 0014, [cloud.md](../../docs/plan/cloud.md),
[cloud-build.md](../../docs/plan/cloud-build.md)). The container command picks the role, as
`infra/modules/control-plane` runs it:

| Role | Does | Port 8080 |
|---|---|---|
| `api` | the panel at `/`, its API (oRPC, `packages/cloud-contract`) on `/api/rpc`, box callback `POST /api/box/callback`, edge login hop `GET /api/edge/authorize` | `/healthz` + panel + API |
| `worker` | job queue: box reconciler (state machine, cloud.md §4) and the janitor every 10 min | `/healthz` only |
| `edge` | `<slug>.<BOX_DOMAIN>` into that box over iroh: login hop, edge cookie, identity header, HTTP and WebSockets | `/healthz` (any host but a box's) |
| `dev` | `api` + `worker` in one process, PGlite, fake provider, fake boxes that report back | 8787 |

## Code

- `src/main.ts` role dispatch, `src/config.ts` environment (zod), `src/log.ts` JSON lines.
- `src/boxes/` lifecycle: `state.ts` (transitions, `failBox`), `reconcile.ts` (one step per job
  run), `provision.ts` (image, claim token, callback token, user data), `callback.ts`,
  `janitor.ts`, `service.ts` (what the panel may do, quota, `canRunBoxes`).
- `src/jobs.ts` the queue (`FOR UPDATE SKIP LOCKED`, leases, backoff, one row per key),
  `src/worker.ts` the loop.
- `src/provider/` `BoxProvider` with `HetznerProvider` (REST via fetch) and `FakeProvider`.
- `src/api/` Hono app, oRPC router, sessions (sign-in flows are C2), `edge-authorize.ts`.
- `src/edge/` the edge: `edge.ts` (host routing, login hop, forwarding), `login.ts` (codes, the
  edge cookie, `next` checks), `proxy.ts` (headers in and out, WebSocket bridge), `transport.ts`
  (`BoxTransport`: iroh in production, plain HTTP to a local stand-in box in tests),
  `iroh-key.ts`, `pages.ts` (starting, stopped, not found).
- `src/keys.ts` `cloud keys`: fresh key material.
- `src/panel.ts` serves the panel's static export: embedded in the binary, from
  `apps/cloud-web/out` when run from source, or `CLOUD_PANEL_ROOT`.
- Schema and migrations: `packages/cloud-db`. Box contracts: `packages/box-cloud`.

## The edge

How a browser reaches a box (cloud-build.md §2, ADR 0016):

1. `https://<slug>.<BOX_DOMAIN>/<path>` without a valid edge cookie → 302 to
   `${APP_URL}/api/edge/authorize?box=<slug>&next=<path>` (page loads only; fetches and sockets
   get 401). Unknown or deleted slugs get a "No box here" page.
2. The api wants the cloud session (else 302 to `/sign-in?next=…`) and that the user owns the box
   (else 404), stores the SHA-256 of a random code in `edge_codes` (60 s, box and user) and
   redirects to `https://<slug>.<BOX_DOMAIN>/__edge/callback?code=…&next=…`.
3. The edge deletes the code's row (single use), sets `__Host-agentbox_edge` (Secure, HttpOnly,
   SameSite=Lax, 8 h; an HMAC-signed `{ box, user, exp }` with a key derived from
   `EDGE_SIGNING_KEY`) and redirects to `next`. `next` must be a path on the same origin, on both
   hops. `/__edge/*` is never forwarded.
4. Every request: the cookie must match the box and its current owner (box rows are cached 5 s);
   a box that is not `ready` shows a starting / stopped / failed page. Requests with an `Origin`
   other than the box's own are refused, WebSocket upgrades need it (sibling boxes are same-site,
   so SameSite alone does not protect). The edge then drops its cookie, hop-by-hop headers,
   `Origin`, `Referer`, `Forwarded`, `X-Forwarded-*`, `X-Agentbox-*`, `X-Iroh-*`, adds
   `X-Agentbox-Edge-Identity` (`issueEdgeIdentity`: `aud` box id, `sub` user id, email, 60 s;
   reused for 30 s per user and box) and forwards over iroh with `EDGE_IROH_KEY`: one client per
   box endpoint, no cookie jar, closed after 10 min idle. Bodies stream both ways (uploads, SSE);
   redirects come back unchanged. The box's `Set-Cookie` passes, except cookies with a `Domain`
   attribute (they would reach every box) or the edge's cookie name.

The box (ADR 0016) trusts the identity only on its iroh listener, from the endpoint in its
`cloud.toml` `[edge] endpoint_id`, signed with `[edge] public_keys`, for the owner whose
`external_id` is `sub`. Without `Origin` the box's CSRF check does not apply; the edge checked it.

The edge needs `DATABASE_*`, `EDGE_SIGNING_KEY` and `EDGE_IROH_KEY`; with `EDGE_ENDPOINT_ID` set
it logs `edge.endpoint_mismatch` (error) when the key belongs to another endpoint id.

## Keys

`cloud keys` (or `bun src/main.ts keys`) prints a fresh `claim-signing-key`, `edge-signing-key`,
`edge-iroh-key` and the matching public `edge_endpoint_id` for infra/README.md step 4, then checks
that iroh-fetch loads and derives the same endpoint id. `cloud keys --check` runs only the check
(no key printed); CI runs it in the ARM64 image.

## Lifecycle

Desired state (`running`, `stopped`, `deleted`) is what the customer asked for; `state` is what
the worker observed. The api only changes the desired state and enqueues `reconcile:<box id>`.

## Panel (`apps/cloud-web`)

Next.js static export (no route handlers, server actions, `proxy.ts`, cookies or dynamic segments),
built with `@workspace/ui`, talking to the api only through `packages/cloud-contract` (TanStack
Query, nuqs for search params). It may import only `@workspace/cloud-contract` and `@workspace/ui`
(dependency-cruiser). `scripts/compile.ts` builds it and embeds it (`--skip-web` reuses `out/`).

| Page | Does |
|---|---|
| `/sign-in/?next=` | "Continue with GitHub" (`GET /api/auth/github/start?next=`) or a magic link (`auth.requestLink {email, next}`); `next` (a path on this origin, `safeNext` in the contract; the edge login hop and expired panel sessions set it) is where both flows end; `?error=` shows a failed sign-in |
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
bun run --cwd apps/cloud compile [--target linux-arm64]   # embeds the target's iroh addon
docker buildx build --platform linux/arm64 -f apps/cloud/Dockerfile .   # from the repo root
```

The dev data lives in `apps/cloud/.data/` (delete it to start over). Fake servers do not survive a
restart, so the janitor fails and re-provisions boxes from an earlier run. The `dev` role needs
the sources (PGlite is not in the binary). After changing `packages/cloud-db/src/schema.ts` run
`bun run --cwd packages/cloud-db db:generate`.
