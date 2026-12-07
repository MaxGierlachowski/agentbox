# apps/cloud: the hosted control plane

One binary, one role per process (ADR 0014, [cloud.md](../../docs/plan/cloud.md),
[cloud-build.md](../../docs/plan/cloud-build.md)). The container command picks the role, as
`infra/modules/control-plane` runs it:

| Role | Does | Port 8080 |
|---|---|---|
| `api` | the panel at `/`, its API (oRPC, `packages/cloud-contract`) on `/api/rpc`, sign-in under `/api/auth`, Stripe webhooks `POST /api/stripe/webhook`, box callback `POST /api/box/callback`, edge login hop `GET /api/edge/authorize` | `/healthz` + panel + API |
| `worker` | job queue: box reconciler (state machine, cloud.md §4), the janitor every 10 min, the billing sweep every 15 min, subscription quantity | `/healthz` only |
| `edge` | `<slug>.<BOX_DOMAIN>` into that box over iroh: login hop, edge cookie, identity header, HTTP and WebSockets | `/healthz` (any host but a box's) |
| `dev` | `api` + `worker` in one process, PGlite, fake provider, fake boxes that report back, fake Stripe, mails on stdout | 8787 |

## Code

- `src/main.ts` role dispatch, `src/config.ts` environment (zod), `src/log.ts` JSON lines.
- `src/boxes/` lifecycle: `state.ts` (transitions, `failBox`), `reconcile.ts` (one step per job
  run), `provision.ts` (image, claim token, callback token, user data), `callback.ts`,
  `janitor.ts`, `service.ts` (what the panel may do, quota, `canRunBoxes`).
- `src/jobs.ts` the queue (`FOR UPDATE SKIP LOCKED`, leases, backoff, one row per key),
  `src/worker.ts` the loop.
- `src/provider/` `BoxProvider` with `HetznerProvider` (REST via fetch) and `FakeProvider`.
- `src/api/` Hono app, oRPC router, sessions, `edge-authorize.ts`.
- `src/auth/` sign-in: `link.ts` (magic links, rate limits), `github.ts` (OAuth with PKCE),
  `routes.ts` (the redirects), `mail.ts` (`Mailer`: SES, console, memory), `email.ts`
  (normalising, disposable domains).
- `src/billing/` `billing.ts` (`Billing` interface), `stripe.ts` (Stripe SDK, webhook signature),
  `fake.ts` (in memory), `service.ts` (subscription state, what it does to boxes, trials,
  Checkout, portal, quantity), `webhook.ts`, `fixtures.ts` (Stripe objects in the API's shapes).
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

## Sign-in

- **Magic link:** `auth.requestLink { email, next? }` stores the SHA-256 of a random token in
  `login_tokens` (15 min, single use) and mails `${APP_URL}/sign-in/confirm/?token=…[&next=…]`, a
  panel page that uses the token only when the person clicks Continue (`auth.consumeLink`, which
  sets the session and answers `next`), so mail scanners that open links cannot burn it. The
  answer is the same for every address; the account is created when the link is used. Limits:
  5 links per address per hour (further requests are dropped quietly) and 20 per client IP
  (`TOO_MANY_REQUESTS`; the IP is the last `X-Forwarded-For` entry, stored as an HMAC with
  `SESSION_SECRET`). Disposable domains get `BAD_REQUEST`.
- **GitHub:** `GET /api/auth/github[?next=…]` sets a signed (`SESSION_SECRET`), HttpOnly state
  cookie with state, PKCE verifier and `next`, then redirects to GitHub (`read:user user:email`).
  The callback checks state and age (10 min), exchanges the code with the verifier and reads the
  primary verified email. The account is found by GitHub id, else by that email (and linked),
  else created. Off while `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET` are unset.
- Both end with a session (random token, SHA-256 row id, 30 days) in `agentbox_session`:
  HttpOnly, Secure outside dev, SameSite=Lax, host-only on the app host. They redirect to `next`
  when it is a same-origin path (the edge sends people to `/sign-in/?next=…`; the panel's sign-in
  page passes `next` on), else to `/`; GitHub failures go to `/?auth_error=<code>` (`github_unavailable`,
  `github_failed`, `github_conflict`, `email_blocked`); the panel shows them on its sign-in page.
- `auth.me`, `auth.logout`. In dev `/api/dev/login` still signs in as a dev user.

## Billing

Stripe behind `Billing` (`stripeBilling`, `FakeBilling`). One price per box size
(`STRIPE_PRICE_STANDARD`).

- `billing.checkout { size }`: creates (or reuses) the Stripe customer, then a Checkout Session in
  subscription mode with `client_reference_id`, card only, card always collected, and
  `trial_period_days: 7` when the customer may have a trial. Refused while a subscription that is
  not canceled exists. `billing.portal` opens the Customer Portal. `billing.status` returns status,
  trial end, period end, `canRunBoxes`, `trialAvailable`, `suspendsAt` (past_due banner),
  `deletesAt`, quota and boxes used.
- `POST /api/stripe/webhook` checks the signature on the raw body (`STRIPE_WEBHOOK_SECRET`),
  records the event id in `stripe_events` and acknowledges an already processed one without work.
  It handles `checkout.session.completed`, `customer.subscription.created|updated|deleted` and
  `invoice.payment_failed|paid` by reading the subscription back from Stripe, so order and
  repeats do not matter. Configure exactly these events on the Stripe webhook endpoint.
- State (cloud.md §4): `trialing` (1 box) and `active` (3 boxes) run; `past_due` runs for 7 days
  (`suspendsAt`), then the sweep marks it `suspended`; `suspended` and `canceled` (also Stripe's
  `unpaid`, `paused`, `incomplete`) set every box's desired state to `stopped` and the customer
  cannot start or create boxes; 30 days later the boxes are deleted. `customers.abuse_flag` stops
  boxes the same way (the admin view's suspension).
- Quantity: creating or deleting a box enqueues `quantity:<customer>`; the worker sets the item
  quantity to the number of boxes of that size, at least 1.
- Trials (cloud.md §7): one per card fingerprint, mailbox (lowercase, `+tag` dropped, Gmail dots
  ignored) and GitHub account, kept as hashed keys in `trial_claims`. Checkout offers no trial
  when the mailbox or GitHub account had one; a card that had one ends the new trial at once
  (`trial_end: now`, logged `billing.trial_denied`). Boxes of trialing customers are capped
  globally by `TRIAL_BOX_CAP`.
- Dev: without `STRIPE_SECRET_KEY` Checkout goes to `/api/dev/checkout`, which completes it on the
  fake and applies `checkout.session.completed` (a 7 day trial).

## Panel (`apps/cloud-web`)

Next.js static export (no route handlers, server actions, `proxy.ts`, cookies or dynamic segments),
built with `@workspace/ui`, talking to the api only through `packages/cloud-contract` (TanStack
Query, nuqs for search params). It may import only `@workspace/cloud-contract` and `@workspace/ui`
(dependency-cruiser). `scripts/compile.ts` builds it and embeds it (`--skip-web` reuses `out/`).

| Page | Does |
|---|---|
| `/sign-in/?next=` | "Continue with GitHub" (`/api/auth/github?next=`) or a magic link (`auth.requestLink { email, next }`); `next` (a path on this origin, `safeNext` in the contract; set by the edge login hop and by expired panel sessions) is where both flows end; shows `auth_error` codes in plain words |
| `/check-email/?email=` | after the link request |
| `/sign-in/confirm/?token=&next=` | the mailed link: "Continue" calls `auth.consumeLink`, then goes to `next` |
| `/` | boxes: state badge, setup progress (polls every 2 s while a box changes), create dialog (name, location, size), Open (`boxes.open`, then the edge's login hop), Stop, Start, Delete with confirmation, "Finish setup" until onboarding is complete, a trial callout while a trial is available |
| `/billing/` | status, trial end or renewal date, boxes used; "Start 7-day trial" or "Subscribe" (`billing.checkout`) or "Manage billing" (`billing.portal`), both redirect to Stripe |
| `/account/` | email, sign out |

Every signed-in page shows a banner for `past_due` (with `suspendsAt`), `suspended` and `canceled`
(with `deletesAt`) and the way out (Portal or Checkout).

```sh
bun run --cwd apps/cloud-web build && bun run --cwd apps/cloud dev   # panel on http://localhost:8787
bun run --cwd apps/cloud dev & bun run --cwd apps/cloud-web dev      # with HMR on :3300 (/api → :8787)
bun run --cwd e2e test:cloud                                         # Playwright against the dev role
```

Open http://localhost:8787/api/dev/login to sign in as the dev user, or sign in with any address:
the dev role prints the mail with the link on stdout.

## Lifecycle

Desired state (`running`, `stopped`, `deleted`) is what the customer asked for; `state` is what
the worker observed. The api only changes the desired state and enqueues `reconcile:<box id>`.

## Box images

`cloud bake --version 0.1.0 [--location fsn1] [--server-types cx33,cpx32]` (needs `HCLOUD_TOKEN`)
boots a server, installs that release, runs `agentbox up --bake` (which scrubs every per-box
identity and powers off), snapshots the disk with the labels `agentbox-role=image` and
`agentbox-release=0.1.0`, and deletes the server. With `AGENTBOX_RELEASE=0.1.0` the worker finds
that snapshot by its labels and remembers it in `images`. `.github/workflows/box-image.yml` runs
this for each published release.

## Hosted e2e

`apps/cloud/e2e/hosted.ts` (CI: `.github/workflows/e2e-hosted.yml`) runs api, worker and edge as
separate processes on Postgres with `BOX_PROVIDER=local`: the machine itself is the one box, so
it needs the release installed (`AGENTBOX_UP=0`) and passwordless sudo. It signs in by mail link,
goes through the fake Checkout, creates a box, waits for its first report and opens it through
the edge over iroh. Only for a throwaway VM or a CI runner: it runs `agentbox up` as root.

## Environment

Set by `infra/modules/control-plane` and `infra/modules/stack`:
`AGENTBOX_ENV` (required: `dev`, `test`, `staging`, `prod`), `PORT`, `APP_URL`, `BOX_DOMAIN`,
`DATABASE_HOST|PORT|NAME|USER|PASSWORD` (`DATABASE_SSLMODE`, default `require`), `HCLOUD_TOKEN`,
`HCLOUD_FIREWALL_ID`, `HCLOUD_BOX_LABELS` (JSON), `HCLOUD_DEFAULT_SIZES` (server types for the
standard size, first available wins), `CLAIM_SIGNING_KEY`, `EDGE_SIGNING_KEY`, `EDGE_ENDPOINT_ID`,
`BOX_CALLBACK_SECRET`, `EDGE_IROH_KEY`, `SESSION_SECRET`, `MAIL_FROM` (an SES verified
identity; the task role needs `ses:SendEmail`), `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`,
`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_STANDARD`, `TRIAL_BOX_CAP` (default
50). The api needs `SESSION_SECRET`, `MAIL_FROM` and the three Stripe values; the worker needs
`STRIPE_SECRET_KEY` and `STRIPE_PRICE_STANDARD`. SSM placeholders (`unset`) count as missing; a
role that misses what it needs logs `config.missing` and exits 1.

Own knobs: `TRIAL_CPU_LIMIT` (default 300, Hetzner counts 100 per vCPU) and
`TRIAL_EGRESS_LIMIT_MBPS` (default 2.5 MB/s): hourly averages above which a trial box is stopped.
`ADMIN_EMAILS` (operators: the `admin.*` procedures and the admin view, see
`docs/runbooks/cloud.md`), `AGENTBOX_RELEASE` (snapshot release in `images`; unset: `ubuntu-24.04` plus the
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
