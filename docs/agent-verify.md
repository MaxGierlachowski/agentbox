# Verifying a change (for agents)

No Mac, VM or accounts needed for the first level.

## Local: `bun run verify` (about 2 min)

Runs in order and stops at the first failure, then prints a summary:
biome check (no writes), typecheck, lint, unit tests, `bun run boundaries`, catalog validation,
then the Playwright UI tests of the box UI and the hosted panel. `VERIFY_SKIP_E2E=1 bun run verify`
skips both (about 25 s).
Fix formatting with `bun run format`.

The UI tests (`e2e/browser`) build the static export of `apps/web`, serve it with
`e2e/static-server.ts` and talk to the in-memory mock server (`e2e/mock-server`, port 7799, which the
specs hardcode). Playwright starts and stops both servers; they are reused only outside CI, so a
leftover `bun mock-server/index.ts` is picked up rather than clashing. Kill strays with
`pkill -f mock-server/index.ts; pkill -f static-server.ts`.

Environment knobs:

- `WEB_PORT` (3199), `MOCK_PORT` (7799).
- `PLAYWRIGHT_BROWSERS_PATH` is passed through turbo. If the browser that matches the installed
  Playwright version is missing, `/opt/pw-browsers/chromium` is used; `CHROME_PATH` overrides both.
  Never run `playwright install` in a sandbox that already has Chromium.
- `PLAYWRIGHT_TRACE=1` records traces on failure (off by default); `WEB_DEV=1` uses `next dev`.

The control plane (`apps/cloud`, `packages/cloud-*`) runs its whole box lifecycle in the unit
tests on PGlite with the fake provider and an injected clock. To run the same tests through Bun's
Postgres driver, point `CLOUD_TEST_DATABASE_URL` at a throwaway database (the tests drop its
tables) and run `bunx turbo test --force --concurrency=1 --filter=@workspace/cloud
--filter=@workspace/cloud-db`; CI does this in the `cloud` job, which also builds the image.

The panel tests (`e2e/cloud`, `bun run --cwd e2e test:cloud`, last step of verify) build the static
export of `apps/cloud-web` and run the real control plane in its `dev` role on port 8798
(`CLOUD_PORT`): PGlite in memory, the fake provider, fake boxes that report back. The api serves
the panel itself; tests sign in through `/api/dev/login` and stub only procedures and pages that
are not built or not reachable (magic link, Stripe, the box behind the edge).

What this proves: types, lint, module rules, unit logic, the catalog, and every UI flow against the
mock of the oRPC contract. It does not prove the real server wired to systemd, Caddy, iroh, Hermes,
Paseo or the streamed Chrome; the mock can drift from the real server.

## Needs a VM: the install workflow

`agentbox up`, systemd units, Caddyfile and listeners, the iroh gateway, Chrome streaming, upgrade
and real logins only run on a Linux machine with systemd. In GitHub this is
`.github/workflows/e2e-install.yml` (path-filtered, on pull requests): it builds the release,
installs it on a hosted Ubuntu VM and checks that `up` reports every service healthy, claims through
the LAN listener, re-runs idempotently and runs `agentbox doctor`. To trigger it, push a branch and
open a PR touching the filtered paths (or run the workflow manually if `workflow_dispatch` is
enabled): `gh workflow run e2e-install.yml --ref <branch>`, then `gh run watch`. It takes up to an
hour; read failures from the job log. `e2e/vm/acceptance.sh` is the same against your own VM over ssh
(`docs/vm-test.md`).
