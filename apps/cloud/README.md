# @workspace/cloud

Agentbox Cloud control plane: one Cloudflare Worker (`agentbox-cloud`, ADR 0018) on
`app.agentbox.mxgi.io`. Plan: `docs/plan/cloud-saas.md`.

```sh
bun run --cwd apps/cloud dev     # http://localhost:8788, SQLite in .data/, fake provider, tick every 2 s
bun run --cwd apps/cloud test
bunx wrangler deploy --dry-run --outdir /tmp/cloud-dist   # from apps/cloud
bunx wrangler d1 migrations apply agentbox-cloud --remote # migrations: packages/cloud-db/migrations
```

The dev server serves the panel export from `../cloud-web/out` (clean URLs) and uses the cookie
`ab_session` without `Secure`; production uses `__Host-ab_session`. Sign in on the dev server goes
to a mock Logto (`LOGTO_ENDPOINT=mock`, the default there) under `/__mock-logto` that signs in any
email without a password; set `LOGTO_ENDPOINT`, `LOGTO_APP_ID`, `LOGTO_APP_SECRET` to use a real
tenant (redirect URI `http://localhost:8788/api/auth/callback`). The mock exists only in `dev.ts`
and tests; the Worker treats `mock` as "not configured".

## Routes

| Route | Auth | |
|---|---|---|
| `GET`/`POST /api/rpc/*` | session cookie | oRPC `cloudContract` (`packages/cloud-contract`); other methods 405 |
| `GET /api/auth/sign-in?mode=signIn\|signUp&next=` | | redirects to Logto (PKCE, `state` and `nonce` kept in D1, bound to a cookie); `signUp` opens the registration screen; `next` only same-origin paths |
| `GET /api/auth/callback` | `state` + browser binding | code exchange, ID token check (JWKS, issuer, audience, expiry, nonce), user by `sub`, session cookie; errors go to `/login?error=` |
| `POST /api/auth/logout` | | ends the session, answers `{ ok, endSessionUrl }` (Logto sign out back to `/login`) |
| `POST /api/logto/webhook` | `logto-signature-sha-256` | `User.Deleted` deletes the local account, `User.Data.Updated` copies email and name; 503 without `LOGTO_WEBHOOK_SECRET` |
| `GET /api/auth/session` | | `{ signedIn }`, always 200 |
| `POST /api/stripe/webhook` | Stripe-Signature | idempotent: the event id is claimed before processing; older events delivered late are skipped; a second live subscription for one box is canceled |
| `POST /api/box/callback` | per-box bearer | ADR 0016 callback |
| `GET /api/healthz`, `GET /api/config` | public | version and last cron run; public settings |
| `POST /api/dev/start-trial` | session cookie | `ENVIRONMENT=development` only (404 otherwise): trialing like the webhook, for e2e |
| everything else | | Workers Static Assets (`env.ASSETS`); misses get `404.html` from the Worker with the security headers and a script-free fallback CSP |

Bodies of the plain routes are zod schemas in `packages/cloud-contract/src/http.ts`. Every `/api`
request other than GET and HEAD (OPTIONS included) must carry `Origin: <APP_URL>` (except the
webhooks and the box callback). The Worker answers only on the custom domain (`workers_dev` and
preview URLs off). An account from before Logto is linked to a Logto user only by a verified email;
the sessions it had end then (account pre-hijacking). Account deletion cancels Stripe, deletes the
Logto user (Management API), then the local data.

## Configuration

Vars (`wrangler.jsonc`): `APP_URL`, `BOX_DOMAIN`, `PROVIDER` (`fake` | `hetzner`), `ENVIRONMENT`,
and for Logto (setup in German: `docs/cloud-logto-setup.md`, ADR 0019):

| Var | |
|---|---|
| `LOGTO_ENDPOINT` | tenant endpoint without `/oidc`, e.g. `https://auth.mxgi.io` (self hosted, custom domain) or `https://<tenant>.logto.app`; https only outside development |
| `LOGTO_APP_ID` | App ID of the "Traditional web" app |
| `LOGTO_ACCOUNT_URL` | optional: account page the panel links to; default `<LOGTO_ENDPOINT>/account` (Account Center), `?redirect=<APP_URL>/account` is added |

Secrets (`wrangler secret put`, all optional):

| Secret | Without it |
|---|---|
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_STANDARD` | `billing.get` says `configured: false`, checkout fails with a clear message, webhook answers 503 |
| `LOGTO_APP_SECRET` (with the two vars above) | `/api/config` says `authConfigured: false`, `/login` and `/signup` say "Sign in is being set up", sign in redirects to `/login?error=unavailable` |
| `LOGTO_M2M_APP_ID`, `LOGTO_M2M_APP_SECRET` | account deletion answers 412 "not available yet"; name changes are not copied to Logto |
| `LOGTO_MANAGEMENT_RESOURCE` | default `https://<tenant>.logto.app/api` for `*.logto.app` endpoints, else `https://default.logto.app/api` (self hosted). Set it for Logto Cloud behind a custom domain |
| `LOGTO_WEBHOOK_SECRET` | `/api/logto/webhook` answers 503 (email changes then reach us at the next sign in) |
| `CLAIM_SIGNING_KEY` (Ed25519 private JWK JSON) | fake mode uses an ephemeral key; `hetzner` refuses to provision |
| `HCLOUD_TOKEN` | `hetzner` jobs fail |

`HCLOUD_API_URL` (var) points the Hetzner client at another server with the same API: staging uses
`apps/box-runner`, which builds the boxes on our Proxmox host.

`EDGE_PUBLIC_KEY` (var) turns on "Open" in the panel through `apps/cloud-edge` on `BOX_DOMAIN`. Set it
only once that service runs: provisioning asks it for the identity each new box has to trust.

Generate a claim key: `bun -e 'import {generateKeyPair,exportJWK} from "jose"; const k=await generateKeyPair("EdDSA",{crv:"Ed25519",extractable:true}); console.log(JSON.stringify(await exportJWK(k.privateKey)))'`.

## Staging

`agentbox-cloud-staging` on `staging.agentbox.mxgi.io` (`env.staging` in `wrangler.jsonc`): own D1
database, own Logto app, Stripe test keys. Deploy any branch with the workflow "Deploy cloud"
(target `staging`). Its secrets are separate from production; `HCLOUD_TOKEN` is the runner's
`RUNNER_TOKEN`.

## Reconciler

`scheduled()` runs every minute and ticks up to five times, 10 s apart, while boxes are moving.
A tick records `last_cron_at`, plans every box with the pure `planBox` (`src/boxes/state.ts`),
runs due jobs (create, start, stop, destroy; lock, backoff 30 s · 2ⁿ, three attempts, then
`failed` with a readable error), simulates the box callback in fake mode and runs the janitor
every 10 minutes (orphan servers, expired tokens, canceled subscriptions after 30 days).
Ticks hold a lease in `system_state` (`reconcile_lock`, 2 min) so cron runs, the post-webhook
pass and the dev loop never overlap, and `jobs_open_box_idx` allows one open job per box.
Billing drives boxes: trialing/active run, past_due runs for 7 days, canceled/unpaid suspend
(power off, disk kept).
