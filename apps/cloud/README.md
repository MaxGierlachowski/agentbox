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
`ab_session` without `Secure`; production uses `__Host-ab_session`.

## Routes

| Route | Auth | |
|---|---|---|
| `POST /api/rpc/*` | session cookie | oRPC `cloudContract` (`packages/cloud-contract`) |
| `POST /api/auth/passkey/register/options` · `/verify` | Turnstile on signup | signup (signed out) or add a passkey (signed in) |
| `POST /api/auth/passkey/login/options` · `/verify` | | sign in |
| `POST /api/auth/magic/request`, `GET /api/auth/magic/verify?token=` | Turnstile | email link, bound to the requesting browser |
| `POST /api/auth/logout` | | |
| `POST /api/stripe/webhook` | Stripe-Signature | idempotent via `stripe_events` |
| `POST /api/box/callback` | per-box bearer | ADR 0016 callback |
| `GET /api/healthz`, `GET /api/config` | public | version and last cron run; public settings |
| everything else | | Workers Static Assets (`env.ASSETS`) |

Bodies of the plain routes are zod schemas in `packages/cloud-contract/src/http.ts`. Every non-GET
`/api` request must carry `Origin: <APP_URL>` (except webhook and callback).

## Configuration

Vars (`wrangler.jsonc`): `APP_URL`, `BOX_DOMAIN`, `PROVIDER` (`fake` | `hetzner`), `ENVIRONMENT`,
`TURNSTILE_SITE_KEY`.

Secrets (`wrangler secret put`, all optional):

| Secret | Without it |
|---|---|
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_STANDARD` | `billing.get` says `configured: false`, checkout fails with a clear message, webhook answers 503 |
| `RESEND_API_KEY`, `MAIL_FROM` | magic link answers 503 "Email sign in is not available" |
| `TURNSTILE_SECRET` | Turnstile is skipped |
| `CLAIM_SIGNING_KEY` (Ed25519 private JWK JSON) | fake mode uses an ephemeral key; `hetzner` refuses to provision |
| `HCLOUD_TOKEN` | `hetzner` jobs fail |

Generate a claim key: `bun -e 'import {generateKeyPair,exportJWK} from "jose"; const k=await generateKeyPair("EdDSA",{crv:"Ed25519",extractable:true}); console.log(JSON.stringify(await exportJWK(k.privateKey)))'`.

## Reconciler

`scheduled()` runs every minute and ticks up to five times, 10 s apart, while boxes are moving.
A tick records `last_cron_at`, plans every box with the pure `planBox` (`src/boxes/state.ts`),
runs due jobs (create, start, stop, destroy; lock, backoff 30 s · 2ⁿ, three attempts, then
`failed` with a readable error), simulates the box callback in fake mode and runs the janitor
every 10 minutes (orphan servers, expired tokens, canceled subscriptions after 30 days).
Billing drives boxes: trialing/active run, past_due runs for 7 days, canceled/unpaid suspend
(power off, disk kept).
