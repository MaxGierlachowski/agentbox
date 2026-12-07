# 0022 – Image bake, memory limits and swap

- Status: accepted
- Date: 2026-12-07

## Context

A hosted box should be ready about two minutes after sign-up (cloud.md §4). A full `agentbox up` on
a fresh server takes 5 to 8 minutes, most of it downloads (Hermes alone is about 2 GB). Servers are
therefore created from a snapshot of a machine where everything is installed. That snapshot must not
carry anything that makes a box unique, or every box made from it would share secrets, the iroh key
and the machine id. The hosted default is a server with 8 GB RAM, which Chrome, Hermes, Hermes UI and
several coding agents can exhaust; today one runaway process can take the whole box down, sshd
included.

## Decision

**`agentbox up --bake`** (on a fresh Ubuntu 24.04 server, then power off and snapshot):

- runs every install step (base packages, users, agentbox, Node, Paseo, Claude Code, gh, glab, Caddy,
  the iroh gateway, KasmVNC, Chrome, Hermes, the companion tarballs, helpers) and nothing after: no
  config, no units, no service start, so no identity is made;
- refuses on a machine that already has a database, with `cloud.toml`, a claim token or
  `--skip-install`;
- ends with `scrub.sh`: empties `/etc/agentbox` and `/var/lib/agentbox/{state,secrets,cache,iroh,
  iroh-access,caddy,chrome-profile}` (the directories stay), removes the CLI and agent tokens, the
  first-run file, KasmVNC's throwaway key pair and password file, the snakeoil TLS pair and the
  random seed; empties `/etc/machine-id` (systemd makes a new one at the next boot); runs
  `cloud-init clean --logs --seed` and removes the SSH host keys (cloud-init makes new ones; without
  cloud-init the keys stay, because sshd would not start without them); removes the swap file;
  vacuums the journal, truncates logs, cleans apt lists and caches, `/tmp`, `/var/tmp` and shell
  history.
- The install stamps in `/var/lib/agentbox/up-state.json` stay, except KasmVNC's and the swap's: the
  first boot runs those two again (seconds) and skips everything else.

The first boot is the existing hosted path, `agentbox up --claim-token … --trusted-device …` from
cloud-init (`renderUserData` in `packages/box-cloud`): it writes config and units and makes every
identity: agentbox's secrets, the age identity, the iroh key, the CLI and agent tokens, KasmVNC's
key; a self-hosted image would make the LAN TLS key the same way.

**Memory limits per unit**, as a percentage of RAM so they scale with the machine. Sized for 8 GB;
`MemoryHigh` throttles and reclaims, `MemoryMax` is the hard ceiling:

| Unit | MemoryHigh | MemoryMax | On 8 GB | Why |
|---|---|---|---|---|
| `agentbox-paseo` (daemon and every coding agent) | 40% | 50% | 3.2 / 4 GB | several Claude Code or Codex agents with their builds |
| `agentbox-hermes` (gateway, MCP servers it starts) | 20% | 25% | 1.6 / 2 GB | Python gateway, tools, MCP children |
| `agentbox-chrome` | 20% | 25% | 1.6 / 2 GB | a handful of logged-in tabs |
| `agentbox-config` (incl. apt and npm installs it runs) | 12% | 18% | 0.96 / 1.44 GB | toolkit installs run in its cgroup |
| `agentbox-hermes-ui` | 10% | 15% | 0.8 / 1.2 GB | large Hermes homes (the upgrade e2e has 150k sessions) |
| `agentbox-kasmvnc` | 4% | 6% | 0.32 / 0.48 GB | one 1600x900 display |
| `agentbox-caddy`, `agentbox-iroh` | 2% | 4% | 0.16 / 0.32 GB | proxies |

The ceilings add up to more than 100% on purpose: they stop one unit from taking the box, they do
not partition it. Paseo, Hermes, Chrome and the config server have `OOMPolicy=continue`: when the
kernel kills one child (an agent, a renderer, an installer), the service keeps running. Owners change
a limit with a drop-in (`systemctl edit agentbox-paseo`, `MemoryMax=70%`), which `agentbox up` keeps.

**Swap:** `agentbox up` adds `/agentbox.swap` (half the RAM, 1 to 4 GB, `vm.swappiness = 10`) on a
machine without any swap and with at least that plus 10 GB free on `/`. Machines with swap, small
disks and containers are left alone. The bake removes the file; the first boot makes it again.

## Consequences

- A box from the snapshot boots in the time the first `up` needs for config and service starts plus
  the bridge's Python dependencies, instead of a full install.
- The snapshot belongs to one agentbox version; each release gets a new snapshot (pipeline: package
  15 of `docs/plan/cloud-build.md`). Servers made from an older snapshot update themselves (ADR 0021).
- Tested in CI with two systemd containers committed from one baked container (`bake` job in
  `e2e-install.yml`): different secrets, age identity, iroh key and endpoint id, tokens, KasmVNC key
  and machine id. The container has no cloud-init, so the SSH host key renewal is only proven on a
  real server.
- The swap file stays when agentbox is uninstalled (like the apt packages).
