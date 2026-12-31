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
| `GET /.well-known/agentbox`, `POST /api/signin` | address and password | sign in of the apps (ADR 0026): checked at Logto's Management API, which has no limits, so ours count (`password`, `passwordIp`); answers every box the person may use with a ticket for this device; open for every origin, no cookie, never 401 or 403 |
| `POST /api/signin/start`, `/api/signin/finish` | a secret of the app | the same through the browser: the app shows four digits, `/connect` asks for them (`connect.*`) |
| `GET /api/edge/box?host=` | | the edge: box id and iroh id of a running box |
| `GET /api/auth/session` | | `{ signedIn }`, always 200 |
| `GET /api/billing/return?box=&session_id=&flow=` | session cookie | where Checkout and the portal send the customer: reads the result from Stripe (no webhook needed), copies a new default card to the subscriptions and pays their overdue invoices with it, redirects to the panel |
| `POST /api/stripe/webhook` | Stripe-Signature | an event only says which subscription changed: its state is read from Stripe, so order and repeats do not matter; the event id is recorded after processing. A live subscription without a box to pay for (deleted box, second checkout) is refunded and canceled |
| `POST /api/box/callback` | per-box bearer | ADR 0016 callback |
| `POST /api/box/google/start`, `/token`, `/refresh` | per-box bearer | ADR 0023: a box asks for a consent at Google, collects the tokens once, renews them; 404 without the app at Google |
| `GET /connect-google?request=`, `POST /api/google/open`, `GET /api/google/callback` | session cookie of the box's owner | the consent page, the way to Google and back |
| `GET /api/healthz`, `GET /api/config` | public | version and last cron run; public settings |
| `POST /api/dev/start-trial` | session cookie | `ENVIRONMENT=development` only (404 otherwise): trialing like the webhook, for e2e |
| everything else | | Workers Static Assets (`env.ASSETS`); misses get `404.html` from the Worker with the security headers and a script-free fallback CSP |

Bodies of the plain routes are zod schemas in `packages/cloud-contract/src/http.ts`. Every `/api`
request other than GET and HEAD (OPTIONS included) must carry `Origin: <APP_URL>` (except the
webhooks, the box callback and the sign in of the apps). The Worker answers only on the custom domain (`workers_dev` and
preview URLs off). An account from before Logto is linked to a Logto user only by a verified email;
the sessions it had end then (account pre-hijacking). Deleting a box expires its
open checkout and cancels its subscription first. Account deletion does that for every box, deletes
the Logto user (Management API) and the Stripe customer, then the local data.

## Configuration

Vars (`wrangler.jsonc`): `APP_URL`, `BOX_DOMAIN`, `BACKENDS` ([below](#backends)), `ENVIRONMENT`,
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
| `LOGTO_M2M_APP_ID`, `LOGTO_M2M_APP_SECRET` | signing in with the app always leads to the browser; account deletion answers 412 "not available yet"; name changes are not copied to Logto |
| `LOGTO_MANAGEMENT_RESOURCE` | default `https://<tenant>.logto.app/api` for `*.logto.app` endpoints, else `https://default.logto.app/api` (self hosted). Set it for Logto Cloud behind a custom domain |
| `LOGTO_WEBHOOK_SECRET` | `/api/logto/webhook` answers 503 (email changes then reach us at the next sign in) |
| `CLAIM_SIGNING_KEY` (Ed25519 private JWK JSON) | with only `fake` an ephemeral key; real backends refuse to provision |
| `HCLOUD_TOKEN` | nobody can order on Hetzner |
| `PROXMOX_TOKEN` (the `RUNNER_TOKEN` of `apps/box-runner`) | nobody can order on Proxmox |
| `GOOGLE_CLIENT_SECRET` (with the var `GOOGLE_CLIENT_ID`; staging only until Google has verified the app) | boxes do not offer Gmail, Calendar and Drive through Agentbox's app |
| `ALLOWED_EMAILS` (staging: comma separated addresses; ends open sessions of all others) | everybody can sign up; with the var `INVITE_ONLY=1` (staging) nobody |
| `RESEND_API_KEY` (with the var `MAIL_FROM`, e.g. `Agentbox <no-reply@example.com>`, its domain verified in Resend) | no emails (box ready, build failed, trial ends in 2 days, payment failed); `/api/config` says `emailConfigured: false` |

`JOURNEY=1` (var, staging) turns on the new journey: panel, order, build and introduction. The panel reads
it as `journey` in `/api/config`; without it everything stays as before.

Voucher codes are Stripe promotion codes: Products → Coupons → New, 100 % off, duration `Forever` (free for
good) or `Once` (first month free), then "Use customer-facing promotion codes" with a redemption limit. The
customer types the code before the checkout (`billing.voucher`, `billing/voucher.ts`). A voucher takes the place of
the free trial, because the empty invoice of a trial would use up a `Once` coupon. Only a code that makes the box free
for good skips the card. It counts for that subscription: a box that is ordered again needs a new code. A restricted
Stripe key also needs read access to promotion codes and coupons.

`STRIPE_TAX=1` (var) lets Stripe Tax add VAT at checkout and asks for the billing address and a VAT id. It
needs an active registration under Tax in the Stripe account; whether prices include VAT is set there too.

`EDGE_PUBLIC_KEY` (var) turns on "Open" in the panel through `apps/cloud-edge` on `BOX_DOMAIN`. Set it
only once that service runs: provisioning asks it for the identity each new box has to trust.

Generate a claim key: `bun -e 'import {generateKeyPair,exportJWK} from "jose"; const k=await generateKeyPair("EdDSA",{crv:"Ed25519",extractable:true}); console.log(JSON.stringify(await exportJWK(k.privateKey)))'`.

## Backends

A backend is a place where boxes run: `hetzner`, `proxmox` (our own host behind `apps/box-runner`) and
`fake`, which only simulates servers. `BACKENDS` (var) lists the ones in use, for example `hetzner,proxmox`.
The first is the default and open to everybody. Each other one is only for users listed in `backend_access`;
they get tabs in the order form. Give and take access by hand (`--env staging` for staging):

```sh
bunx wrangler d1 execute DB --remote --command \
  "INSERT INTO backend_access (user_id, backend) SELECT id, 'proxmox' FROM users WHERE email = 'max@example.com'"
bunx wrangler d1 execute DB --remote --command \
  "DELETE FROM backend_access WHERE backend = 'proxmox' AND user_id = (SELECT id FROM users WHERE email = 'max@example.com')"
```

A box stays on its backend (`boxes.backend`), also when its owner loses the access or the default changes. So
take a backend out of `BACKENDS` only when no box is left on it. A backend without its credentials is not
offered, and when that is the default, nobody without other access can order.

| Backend | Settings |
|---|---|
| `hetzner` | `HCLOUD_TOKEN` (secret), `HCLOUD_IMAGE` (snapshot id) |
| `proxmox` | `PROXMOX_TOKEN` (secret), `PROXMOX_API_URL` (the runner, with `/v1`), `PROXMOX_IMAGE` (template id) |
| `fake` | none; checkout refuses live Stripe keys, nobody pays for a simulated box |

The image is a prepared one ([how to build it](../box-runner/README.md#prepared-image)): ready in under 2
minutes instead of 8 to 10. The panel promises 2 minutes, so set it before going live. Servers carry the label
`agentbox-env` (host of `APP_URL`), and the janitor only sees servers with its own, so staging and production
can share one host.

To add a cloud, for example AWS: add its id to `BACKEND_IDS` and its regions to `LOCATIONS` in
`packages/cloud-contract/src/constants.ts`, implement `BoxProvider` in `src/provider/`, register it in
`src/provider/backends.ts` and read its settings in `src/env.ts`. Regions people may choose also need a
line in `PLACES` in `apps/cloud-web/app/new/new-box.tsx`.

## Staging

`agentbox-cloud-staging` on `staging.agentbox.mxgi.io` (`env.staging` in `wrangler.jsonc`): own D1
database, own Logto app, Stripe test keys. Deploy any branch with the workflow "Deploy cloud"
(target `staging`). Its secrets are separate from production. The runner's token is still called
`HCLOUD_TOKEN` there: before Hetzner joins `BACKENDS`, set it as `PROXMOX_TOKEN` as well.

## Reconciler

`scheduled()` runs every minute and ticks up to five times, 10 s apart, while boxes are moving.
A tick plans every box with the pure `planBox` (`src/boxes/state.ts`), runs due jobs, simulates the
box callback in fake mode and records `last_cron_at` once all of it worked. Jobs lock and back off
30 s · 2ⁿ up to 10 min. A build gives up after eight attempts (`failed`, Retry builds a new server);
start, stop and destroy keep trying and say so in `box.error`. Stop asks the system to shut down and
cuts the power after 2 min. A box that was ready before never fails because it does not answer; a
first build that gets stuck is built again once by itself. Without a free server (box runner) no
checkout opens (paid boxes that wait for a server and other open checkouts count as taken; a checkout
expires after 31 minutes), and a box that is already paid asks again every minute instead of failing. State
changes only apply while the box is still in the state they were planned for (`setBoxState`).
The janitor runs every 10 minutes: orphan servers, checkouts whose webhook never came, subscriptions not read from Stripe for 6 h, trial
reminders, boxes 30 days after their subscription ended or 7 days unpaid, expired tokens.
Ticks hold a lease in `system_state` (`reconcile_lock`, 2 min) so cron runs, the post-webhook
pass and the dev loop never overlap, and `jobs_open_box_idx` allows one open job per box.
Billing drives boxes: trialing/active run, past_due runs for 7 days, canceled/unpaid suspend
(power off, disk kept). An unpaid subscription can be replaced by a new checkout; the old one is
canceled once the new one is paid.

## Links between the panel and a box

- Box to panel: `GET /from-box?box=<id>&to=boxes|access|billing|account|new`. It switches to the team of the
  box first; anything else leads to `/boxes`.
- Panel to box: `boxes.openUrl` with a `BoxPage` (`packages/cloud-contract/src/domain.ts`): `board`, `setup` or
  `settings:<section>` from a fixed list. Until the setup is done every page leads to it: `/hermes/setup` on
  boxes that report `setup_in_app`, `/onboarding` on older ones.
  `autonomy` (`cautious`, `normal`, `full`) only preselects how freely Ace works in the setup.
