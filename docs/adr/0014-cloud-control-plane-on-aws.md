# 0014 – Cloud control plane on AWS, managed with OpenTofu

- Status: accepted
- Date: 2026-12-07

## Context

The hosted offer needs a control plane: signup and login, Stripe billing with a 7 day trial, a web
panel to manage several boxes and jump into each, a provisioner that creates and destroys box VMs,
and an edge that makes a box reachable in the browser. It holds customer accounts and billing state,
never box secrets. The owner wants the base infrastructure on AWS and everything declared as code
with OpenTofu.

## Decision

- **Region:** `eu-central-1` (Frankfurt), close to the Hetzner box locations (ADR 0015).
- **Runtime:** one container image (`apps/cloud`, Bun + Hono + oRPC, the box's stack) started in
  three roles on ECS Fargate: `api` (oRPC API, Stripe webhooks, and the panel as a static Next.js
  export served by Hono, like the box serves its UI), `worker` (provisioner and reconciler), `edge`
  (proxy for `*.box.<domain>` into boxes, ADR 0016).
- **Data:** RDS PostgreSQL (Drizzle, `Bun.sql` driver, no native modules) in private subnets; the
  job queue is a table in it (no Redis). Secrets in SSM Parameter Store (SecureString).
- **Ingress:** one ALB with TLS (ACM): `app.<domain>` goes to `api`, `*.box.<domain>` goes to `edge`.
  The landing page and docs are a static site on S3 + CloudFront at the apex domain.
- **Mail:** SES for magic links and billing notices. **DNS:** Route 53.
- **No NAT gateway:** Fargate tasks run in public subnets with a public IP and security groups that
  only admit the ALB; RDS has no public access. This saves about 35 USD a month per environment.
- **Infrastructure as code:** OpenTofu under `infra/` (modules plus `envs/staging` and `envs/prod`),
  state in S3 with native locking, deploys from GitHub Actions through OIDC (no long-lived AWS keys).
- **Code placement:** this monorepo, as `apps/cloud` and `packages/cloud-*`. dependency-cruiser
  rules keep cloud code out of the box binary and the box UI.

## Consequences

Managed Postgres, TLS and load balancing with no servers to patch, at roughly 60 to 80 USD a month
per environment before traffic. Everything is reproducible from `infra/`. Box VMs are not in
OpenTofu state: they are per customer and the worker creates them through the Hetzner API (ADR 0015).
The edge sees plaintext HTTP between TLS and the box; this is stated in the docs, and paired devices
keep the end-to-end encrypted iroh path.
