# agentbox

An agentbox on a single VM. A Bun binary installs and wires Hermes, agentbox-ui (formerly Hermes UI,
component id `hermes-ui` on the box), Paseo (+ paseo-mcp, paseo-multi-account, hermes-paseo-bridge), a
streamed Chrome, Caddy and one iroh gateway, and serves its own console, Agentbox Setup (the embedded
Next.js app in `apps/web`), through Hono. The plan lives in `docs/plan/00-master-plan.md`,
contracts between repos in `docs/plan/v1-interfaces.md`, decisions in `docs/adr/`.
Continuing the project on a new machine or in a new session: start with `docs/HANDOFF.md`.

## Layout

- `apps/agentbox` – CLI (`up`, `serve`, `otp`, `api`, `connect`, `host apply`), Hono server, services, binary build (`scripts/compile.ts`)
- `apps/web` – Next.js App Router, **static export only**
- `apps/signin` – sign-in service for self-hosters whose box cannot be reached from outside, a container of its own (`docs/sign-in-service.md`)
- `packages/contract` – oRPC contract and run event types, shared by web and server
- `packages/infra` – SQLite/Drizzle, age secret store, filesystem helpers
- `packages/providers` – host installation: pinned component manifest, install scripts, systemd units, Caddyfile
- `catalog/` – curated skills/MCPs/CLIs, role bundles, agentbox skills, SOUL templates (embedded in the binary)
- `e2e` – mock API server (`bun run --cwd e2e mock`), Playwright UI tests (`bun run --cwd e2e test`), VM acceptance harness (`e2e/vm/acceptance.sh`)
- `packages/ui` – design system: `src/components` is vendored shadcn/ui (Radix), `src/composites` is ours
- `packages/ace` – Ace's sphere and the introduction, drawing only; a copy of agentbox-ui `shared/ace` (`bun scripts/sync-ace.ts`, CI compares)
- `packages/typescript-config` – shared tsconfig presets

## Commands

```sh
bun install
bun run dev              # agentbox API on :7777 + next dev on :3100 (open http://localhost:3100)
bunx turbo typecheck lint test
bun run verify           # biome, typecheck, lint, unit, boundaries, catalog, UI e2e; see docs/agent-verify.md
bun run format           # Biome
bun run boundaries       # dependency-cruiser module rules
bun run --cwd apps/agentbox compile [--target linux-x64 --target linux-arm64]
bun run --cwd packages/infra db:generate   # after changing src/db/schema.ts
```

## Rules

- The UI is a static export. No route handlers, server actions, `proxy.ts`, cookies or dynamic
  segments; detail pages use search params via nuqs, wrapped in `<Suspense>`. All server logic
  goes through the oRPC contract in `packages/contract`.
- `apps/web` may only import `@workspace/contract`, `@workspace/ui` and later `@workspace/spec`.
- Add shadcn components from `apps/web` with `bunx --bun shadcn@latest add <name>`; they land in
  `packages/ui/src/components`. Do not edit vendored files beyond what an upstream update would
  keep; build agentbox-specific pieces in `packages/ui/src/composites`.
- Secrets never go into specs, logs, API responses or CLI arguments. Run logs pass through
  redaction in `RunService`.
- Every internal port binds 127.0.0.1 (v1 port map in `docs/plan/v1-interfaces.md`). Only Caddy's
  LAN listener (:8443) may face the network. CDP (9333) is never proxied.
- Edge headers (`X-Agentbox-Via`, `X-Iroh-Remote-Id`) count only together with the Caddy proxy
  secret; `X-Iroh-Remote-Id` only on the iroh listener. Remote access is iroh only (ADR 0009). The one
  exception is Paseo's relay for the Paseo mobile app: off by default, turned on only by the owner in
  Agentbox UI, never by agentbox or Ace (ADR 0029). Don't force it off or on in the unit or install script.
- Every procedure names the right it needs in `packages/contract/src/access.ts` (ADR 0025). A missing right is
  a 409 `missing_right`, never a 401 or 403: the apps sign the device out on those.
- Pin every component in the host manifest; never install "latest" at runtime.
- Hermes is changed only through its CLI/config via `apps/agentbox/src/hermes` (no fork, no core patches).
- Keep `trustedDependencies: []` in the root package.json.
- UI copy is English. `apps/cloud-web` is also German, by the language of the browser: write every visible
  text there as `t("English text")` and add its translation to `lib/de.ts` (a missing one is a type error).

<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->
