# 0015 – Hosted boxes run on Hetzner Cloud

- Status: accepted
- Date: 2026-12-07

## Context

Every hosted customer gets one or more full VMs running the same install as a self-hosted box
(ADR 0011, 0013). VM cost is passed on with a markup, so the box price decides the product price.
The box needs 4 vCPU, 8 GB RAM and about 80 GB disk for comfortable use (4 GB works for light use),
on x64 because of Chrome.

## Decision

- Boxes run on **Hetzner Cloud** in EU locations (Falkenstein, Nuremberg, Helsinki), behind a
  `BoxProvider` interface (`create`, `start`, `stop`, `delete`, `snapshot`, `list` by label) so a
  second provider can be added when Hetzner capacity or prices force it. A fake provider backs tests.
- **Per-customer VMs are not in OpenTofu.** The worker creates them through the Hetzner API and
  labels them `agentbox-box-id=<id>`; a janitor compares the provider inventory with the registry.
  OpenTofu (`infra/modules/hetzner`) only declares what all boxes share: the firewall and labels.
- **Network:** the shared Hetzner firewall allows no inbound traffic at all (no SSH, no HTTP) and
  blocks outbound SMTP. The box only dials out: iroh to the edge and to relays, HTTPS to package
  registries and AI providers. Break-glass access is the Hetzner console, audited.
- **Images:** a snapshot per agentbox release with everything `agentbox up` installs, without any
  per-box identity (secrets, keys, TLS, machine id are generated at first boot). A cold
  `install.sh` run is the fallback when no snapshot exists for a release.
- **Sizes** are a fixed table in the control plane (default 4 vCPU / 8 GB / 80 GB x64), never free
  form. Prices are checked against Hetzner's price list before each Stripe price change.

## Consequences

Low cost per box and EU data residency. Hetzner had two price increases and capacity limits in 2026,
so the provider interface and a price-change clause in the terms are required, not optional. A
stopped Hetzner server is still billed, so "pause" (snapshot, then delete) is the state that saves
money.
