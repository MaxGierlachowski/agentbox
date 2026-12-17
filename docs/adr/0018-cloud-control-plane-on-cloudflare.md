# 0018 – Cloud control plane on Cloudflare Workers

- Status: accepted
- Date: 2026-12-17
- Supersedes: the AWS parts of 0014 for the control plane (api, worker roles, database, site)

## Context

ADR 0014 put the control plane on AWS (ECS Fargate, RDS, ALB) with OpenTofu. The owner's domain
`mxgi.io` lives in Cloudflare, the landing moves to a Cloudflare Worker, and the control plane is a
small CRUD and billing app with a reconciler. AWS adds about 75 USD a month before the first user.

## Decision

- One Worker `agentbox-cloud` on `app.agentbox.mxgi.io` serves the panel (static assets from
  `apps/cloud-web`), the oRPC API, Stripe webhooks and the box callback (`apps/cloud`).
- State lives in D1 (`packages/cloud-db`, Drizzle, SQLite). Tests run the same schema on `bun:sqlite`.
- A Cron Trigger (every minute) runs the reconciler and the jobs table; the janitor every 10 minutes.
- Box VMs stay on Hetzner (ADR 0015) behind a `BoxProvider` interface with a `FakeProvider`.
- The edge (`*.box.<domain>`, iroh client of the box) does not run on Workers. It stays a separate
  service, decided when real boxes launch. Until then boxes are not openable from the panel.
- Sign in is passkey first with an email link fallback (no passwords); Turnstile on public forms.
  Superseded by ADR 0019: sign in runs through Logto.
- Deploys run from GitHub Actions with wrangler.

## Consequences

No fixed cost, no VPC, one deploy target. `infra/` keeps the Hetzner firewall module and the AWS
modules stay unused until removed. D1 limits (single writer, 10 GB) are far above MVP needs.
