# landing/: the GitHub Pages root

The product page lives in `apps/landing` (Astro) and is served at <https://agentbox.mxgi.io/> by the
Cloudflare Worker `agentbox-landing`. That is the only landing page.

GitHub Pages keeps what must stay at its old URLs, assembled by `scripts/build-pages.ts`:

| Source | Published at |
|---|---|
| `landing/index.html` | `/` (redirect to agentbox.mxgi.io) |
| `landing/favicon.svg`, `landing/assets/fonts/` | used by the docs pages |
| `scripts/install.sh` | `/install.sh` (the official installer URL) |
| `docs/plan/00-master-plan.md`, `docs/adr/*` | `/docs/` |
