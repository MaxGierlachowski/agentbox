# 0016 – Pre-claimed boxes and edge identity

- Status: accepted
- Date: 2026-12-07

## Context

A self-hosted box is claimed with a one-time code printed on the console (ADR 0010) and reached over
the LAN, an SSH tunnel or iroh. A hosted customer has no console and no LAN: they sign in on our
website and press "Open". Master plan §19 sketched the hooks; none exists in code yet.

## Decision

- **Claim token.** The control plane signs a single-use JWT (Ed25519, `iss` = control plane,
  `aud` = box id, `sub` = control-plane user id, `email`, `exp` at most 24 h, `jti`). Cloud-init
  passes it to `agentbox up --claim-token <file>`; the box verifies it against the control plane's
  public key (written next to it, pinned per environment), creates the owner with
  `auth_provider = cloud` and `external_id = sub`, and never issues a claim OTP. The token file and
  the cloud-init user data are deleted after use. `agentbox otp` and `reset-owner` stay as root
  break-glass.
- **Trusted edge.** `agentbox up --trusted-device <endpoint id>` adds the edge's iroh endpoint as a
  device of kind `edge`. The edge is an iroh client of the box (no inbound port on the box). It uses a
  separate iroh identity per box, because a relay serves only one connection per identity.
- **Edge identity.** For every request the edge forwards, it adds `X-Agentbox-Edge-Identity`: a JWT
  signed with the edge key (`aud` = box id, `sub` = user id, `exp` 60 s). The box accepts it only on
  the iroh listener, only from the trusted edge device, and only with a valid signature against the
  pinned edge public key (`[edge] public_key` in `config.toml`). It then maps `sub` to the owner for
  this one request; over iroh there is never a session cookie. The existing rule holds: edge headers count only together with the Caddy
  proxy secret, and `X-Iroh-Remote-Id` only on the iroh listener.
- **Box callback.** The box reports `{ version, healthy, onboarding_complete, endpoint_id }` to the
  control plane over HTTPS with a per-box token minted at provisioning. Nothing else leaves the box:
  no secrets, logs or content.
- **Cloud mode** (`[cloud] enabled = true`): no `/setup` page, no LAN listener, no password required
  for the owner (they may still set one for direct iroh devices).

## Consequences

Hosted boxes need no console, OTP or certificate warning: sign up, wait about two minutes, press
Open. The edge key can impersonate any user towards any box, so it lives only in the edge's SSM
parameter, is rotated by publishing a second public key before switching, and the JWT lifetime is
60 s with a per-box audience. Self-hosted boxes are unchanged.
