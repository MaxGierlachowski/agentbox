# 0013 – The box is Linux only

- Status: accepted
- Date: 2026-12-07

## Context

Since rc.5 the repo carried two ways to run the stack: the Linux box (`install.sh`, `agentbox up`)
and `scripts/bootstrap-mac.sh`, which set up Paseo, Hermes, the bridge and Hermes UI for one user on
a Mac. The two drifted apart quickly (the Mac script pinned Paseo 0.17.4 and paseo-mcp 0.8 while the
VM still shipped 0.17.3 and 0.5.0-rc.1), and every component bump had to be done twice. The product
is one box per user, self-hosted on a VM or hosted by us on a VM, and both are the same Linux install.

## Decision

- Agentbox installs on Ubuntu 24.04 (x64, arm64 builds) only. The Mac bootstrap, its doc and its CI
  job are removed.
- The darwin and windows builds of the binary stay: they are the laptop client (`agentbox connect`),
  not a box.
- One version line: `packages/providers/src/host/components.ts` and
  `apps/agentbox/src/host/artifacts.json` are the only pins.

## Consequences

One install path to test and support, and the hosted offer runs exactly what self-hosters run. Mac
users who want the stack locally use a VM. PR #39 (Mac bootstrap bump) is obsolete.
