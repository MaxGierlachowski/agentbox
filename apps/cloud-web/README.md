# @workspace/cloud-web

Agentbox Cloud panel (`app.agentbox.mxgi.io`): Next.js static export served by the
`agentbox-cloud` Worker (`apps/cloud`) as static assets. Plan: `docs/plan/cloud-saas.md` §4 to §9.
Design: Doop canvas ANadttsXAf, page `main` (the frames `NEU · Cloud 2` to `Cloud 5` named in the
plan and in code comments no longer exist).

```sh
bun run --cwd apps/cloud-web build      # next build + scripts/headers.ts (out/_headers, per page CSP)
bun run --cwd apps/cloud dev            # serves out/ with the API on http://localhost:8788
bun run --cwd apps/cloud-web test       # unit (plan constants, headers)
bun run --cwd apps/cloud-web test:e2e   # build + Playwright against the real dev API (port 8789)
                                        # JOURNEY=1 in front: flow.spec walks the new journey
```

- Pages: `/signup`, `/login`, `/new`, `/boxes/provisioning?id=`, `/boxes`, `/billing`, `/account`,
  `/` (redirects by `me.next`), 404. All `noindex`.
- Theme and shared pieces: `packages/ui/src/styles/stage.css` and `packages/ui/src/composites/stage`
  (ShimmerButton, BeamCard, HermesOrb, SignalPill, StageTopBar). CSS only animations, off under
  `prefers-reduced-motion`.
- Only types come from `@workspace/cloud-contract`; values used at runtime live in `lib/plans.ts`
  (importing contract values would ship zod to the browser). `lib/plans.test.ts` guards drift.
- e2e drives a box to ready without Stripe through `e2e/start-trial.ts`, which marks the
  subscription trialing directly in `apps/cloud/.data/dev.sqlite`.
