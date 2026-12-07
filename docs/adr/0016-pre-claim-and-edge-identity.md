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
  device of kind `edge`. The edge is an iroh client of the box (no inbound port on the box).
- **Edge identity.** For every request the edge forwards, it adds `X-Agentbox-Edge-Identity`: a JWT
  signed with the edge key (`aud` = box id, `sub` = user id, `exp` 60 s). The box accepts it only on
  the iroh listener, only from the trusted edge device, and only with a valid signature against the
  pinned edge public keys (`[edge] public_keys` in `cloud.toml`). It then maps `sub` to the owner and
  sets the normal session. The existing rule holds: edge headers count only together with the Caddy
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

## Implementation notes (B5, 2026-12-07)

- `/etc/agentbox/cloud.toml` (format in `packages/box-cloud`) switches cloud mode on; without it,
  or with `enabled = false`, a box behaves exactly as a self-hosted one. Key lists allow a rotation.
- `agentbox up` first moves the claim and callback token files into a root-only stash
  (`/etc/agentbox/secrets/cloud-claim`), because `/run/agentbox` becomes the service user's runtime
  directory once agentbox starts. With the services up it hands both to the config server through
  the CLI-token-only `admin.cloudClaim` procedure, which verifies the token, records its `jti`
  (`kv: cloud.claim.jtis`), creates the owner (`auth_provider = cloud`, `external_id = sub`, no
  password), trusts the edge and stores the callback token in the secret store. Then the stash and
  cloud-init's copies (`user-data.txt`, `user-data.txt.i`, `cloud-config.txt`, `scripts/runcmd`)
  are deleted. A re-run is a no-op; a token of another user is refused.
- The edge device (kind `edge`) is no user device: hidden from the device list, unable to redeem a
  pairing code, and without identity unless the request carries a valid edge identity. A valid one
  also sets the box's session cookie, but every request from the edge still needs the header.
  Caddy strips the header on `:8080` and `:8443`.
- Cloud mode renders no `:8443` site and serves neither `/setup` nor `POST /api/setup/claim`.
  `agentbox otp` refuses; `agentbox reset-owner` is the break-glass (a password for the SSH
  tunnel). A cloud owner may set a first password without a current one (API; the Settings form
  still asks for a current password).
- The reporter runs in the config server: it looks every 30 s, posts on change and at least every
  `REPORT_INTERVAL` (300 s), and retries failures with backoff (30 s doubling, at most 300 s).
- Open: the provider's metadata service keeps serving the user data. The claim token is single use
  and expires within 24 h; the callback token stays readable there for local processes until the
  metadata address is blocked for non-root users (#9).
