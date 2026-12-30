# Hosted box: cloud hooks (ADR 0016)

What a box does differently when the control plane (`apps/cloud`) created it. Self-hosted boxes have
no `/etc/agentbox/cloud.toml` and behave exactly as before.

## Inputs (written by cloud-init, `apps/cloud/src/provider/cloud-init.ts`)

- `/etc/agentbox/cloud.toml`: `[cloud] enabled, box_id, control_plane, public_key` (Ed25519 JWK `x`),
  `[edge] public_key, endpoint_id` (empty without an edge), `[callback] url, token`.
  Read by `apps/agentbox/src/cloud/config.ts` (path override: `AGENTBOX_CLOUD_CONFIG`); a malformed
  file stops the service instead of falling back to self-hosted. `agentbox up` makes it
  `root:agentbox 0640` so the service can read the callback settings.
- `[cloud] auto_update` (optional): `true` on boxes ordered since 2026-12-28, automatic updates are then on until
  the owner turns them off under Settings → About.
- `[cloud] template` (optional): what the box was ordered for, JSON as base64url:
  `{ name, roles, instructions, assistants: [{ name, purpose }], routines: [{ name, prompt, repeat, time, timezone }], first_task }`. It answers the setup's question about the owner's work: roles, tools (installed right away) and the
  first task are in place when the chat opens;
  the assistants are created next to Ace in the background;
  the routines are scheduled when the setup is completed for the first time (`hermes/routines.ts`);
  the instructions become the section "Your purpose" of Ace's instructions when they are first written
  and belong to the owner from then on. Unknown roles are skipped, an unreadable value is ignored.
- `/run/agentbox/claim.jwt`, passed as `agentbox up --claim-token /run/agentbox/claim.jwt`. The token
  is only ever a file path on the command line.

## Claim

`up` posts the token to `POST /api/cloud/claim` (loopback, CLI token only). The server verifies it
(`cloud/claim.ts`, `jose`): `EdDSA` only, `iss` = `control_plane`, `aud` = `box_id`, `exp`/`iat`/`nbf`
with 2 min skew, at most 24 h between `iat` and `exp`, `jti`, `sub`, `email` required. It then creates
the owner (`auth_provider = cloud`, `external_id = sub`, no password) and records the `jti` in
`claim_tokens` in one transaction (`Auth.claimCloud`). The token file is deleted after the box accepted
it. Re-running `up` with the same token is a no-op; another token, or a recorded `jti`, is rejected.
No claim OTP is printed.

## Cloud mode (`[cloud] enabled = true`)

- `/setup` and `POST /api/setup/claim` answer 404. Break glass: `sudo agentbox otp` issues a claim code,
  which reopens them until it is used or expires (reach the box over SSH: `ssh -L 8080:127.0.0.1:8080`).
  `sudo agentbox reset-owner` lets a cloud owner set a password.
- No LAN listener: `up` renders the Caddyfile without the :8443 block; `--listen lan` is refused.
- The edge pinned in `[edge]` is let through the iroh gateway (device of kind `edge`, not shown in the
  device list; `DeviceService.trustEdge`, after the claim and at every start). It counts as the owner
  only while a request carries a valid `X-Agentbox-Edge-Identity` (`cloud/edge.ts`: Ed25519 against
  `[edge] public_key`, `aud` = box id, `sub` = owner, 60 s). It cannot be paired. `--trusted-device`
  only has to match `[edge] endpoint_id`.

## Callback

`cloud/callback.ts`, started by `server/start.ts` when `[callback]` is set. Every minute it samples
`{ healthy, onboarding_complete, ai_connected, endpoint_id, edge_trusted, members, devices, pairing_until }` and posts
`{ box_id, version, ...that }` with `Authorization: Bearer <token>` when it changed or 5 minutes
passed. 10 s timeout, 3 attempts with jittered backoff on network errors, 5xx and 429. Logs carry the
HTTP status only, never the token or body.

- `healthy`: every agentbox systemd unit active and its health check passing.
- `onboarding_complete`: onboarding `finishedAt` is set.
- `ai_connected`: Hermes has a working model (`ai.hermesReady`).
- `edge_trusted`: the edge from `[edge]` may connect; the panel offers "Open" only then.
- `members`: team members who paired a device. The answer `{ gone: [...] }` names those who may no
  longer use the box; their devices are removed.
- `devices`, `pairing_until`: the endpoint ids that may connect, and until when a pairing window is open. Our
  relay lets exactly these in (ADR 0027). The answer `{ relay: { url } | null }` names the relay the box uses.
- `endpoint_id`: the iroh gateway's endpoint id, `""` while unknown.
