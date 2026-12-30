# 0027 – Which relay a box uses

- Status: accepted
- Date: 2026-12-30

## Context

Boxes and devices meet at the public iroh relays. For Agentbox Cloud that is a dependency on somebody else's
free service, and self-hosters had no supported way to use a relay of their own.

## Decision

- **Cloud boxes use our relay** (`apps/cloud-relay`), self-hosted ones the public relays unless their owner enters
  an own one (`docs/own-relay.md`).
- **The box is the source.** It decides (`apps/agentbox/src/relay`), puts the relay into new links and tells its
  devices with `relay/get`; they keep it for their next connection. The control plane names the relay in its
  answer to the callback, so existing boxes move with their next report and nothing is baked into cloud-init.
- **One relay at a time.** With several, the gateway takes the fastest instead of the first. The box leaves a
  relay that has not worked for 2.5 minutes for the public ones and goes back once it answers.
- **Our relay is not an open one.** It asks the Worker about every endpoint id. Boxes report the ids that may
  connect; unknown ones get in only while some box pairs a device, ten minutes at most. Admission by id
  works with released apps; a token in the URL does not.
- **Own relays have an access key** at most (`access.shared_token`). Everybody signed in gets it, because the
  devices need it; it protects the relay's bandwidth, not the box.
- **The gateway reads its relay at the start only**: `agentbox host apply relay` takes it on stdin, checks address
  and key, writes `/etc/agentbox/env/iroh.env` and restarts the gateway if something changed.
- **Answers are compressed** by Caddy, JSON and assets only and never a stream. Over iroh a client has to say
  that it unpacks them (`X-Agentbox-Compress`), because released ones do not.

## Consequences

- Devices find a box on a new relay by its published address, so moving Cloud boxes needs no pairing. Only an own
  relay with an access key locks out devices that do not know it yet; they pair once more.
- A change of the relay cuts open connections for a moment; the apps reconnect.
- The relay sees who talks to whom and how much, never what.
- If the relay and the Worker are both unreachable for new devices, pairing waits; devices known within the last
  30 days are let in by the relay's own memory.
