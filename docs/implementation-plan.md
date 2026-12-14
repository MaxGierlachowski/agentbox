# Implementation plan

The v1 plan lives in [docs/plan/](plan/):

- [00-master-plan.md](plan/00-master-plan.md): decision-complete plan (architecture, host layout,
  access and auth, onboarding, catalog, work packages, acceptance test)
- [v1-interfaces.md](plan/v1-interfaces.md): pins, paths, ports and the contracts between the
  repositories (Agentbox UI, formerly Hermes UI; paseo-mcp, paseo-multi-account, hermes-paseo-bridge)
- [01-benchmark-mac-setup.md](plan/01-benchmark-mac-setup.md): the setup v1 must reproduce on a VM
- [02-repo-audit.md](plan/02-repo-audit.md), [03-ux-and-catalog.md](plan/03-ux-and-catalog.md),
  [04-browser-and-runtime.md](plan/04-browser-and-runtime.md): inputs
- [05-review.md](plan/05-review.md): fact-check of the plan against the real tools

Decisions are recorded in [docs/adr/](adr/) (0008–0012 for v1). Spike results are in
[docs/spikes/](spikes/).
