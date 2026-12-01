Release candidate 4 of agentbox v1: your own agent box on one Ubuntu 24.04 VM.

Changes since rc.3:
- **Current Hermes UI:** the box serves hermes-ui v0.4.0-rc.1 (board, inbox with automations,
  `/api/notify`, desktop and phone app) behind `/hermes`.
- **Native apps ↔ box:** Devices → Pair a device has an **App** tab; the Hermes UI desktop app and
  phone app pair with the box's link over iroh (desktop app from hermes-ui `desktop-spike-12`).
- **Upgrade of an existing box keeps everything:** a large, imported Hermes home (own SOUL, profiles,
  cron jobs, multi-GB `state.db`) and Hermes UI's data survive `agentbox up` (tested rc.3 → rc.4).
- Fixed: Hermes UI "disk I/O error" on a large `state.db` (SQLite temp dir, #31); onboarding no longer
  overwrites a SOUL.md you brought, and a skipped SOUL step writes nothing (#32); the box's own AI
  checks run without your persona, memory and tools and pass in any language (#34).
- Scripts on the box can post to Hermes UI's inbox (`HERMES_UI_NOTIFY_TOKEN`/`_URL` in `$HERMES_HOME/.env`).

Upgrade an existing box:

```sh
curl -fsSL https://maxgierlachowski.github.io/agentbox/install.sh | sudo AGENTBOX_UP=1 sh
```

New box: the same command, then open the printed `https://<lan-ip>:8443/setup/#otp=…` link, enter the
one-time code, and follow the onboarding. Step by step: `docs/vm-test.md`.

**What gets installed (pinned, checksum-verified):** Hermes agent v0.23.3, Hermes UI 0.4.0-rc.1,
Paseo 0.17.3 with paseo-mcp 0.5.0-rc.1 and paseo-multi-account 1.1.0, hermes-paseo-bridge 0.1.0,
Claude Code 2.1.330, gh 2.105.0, glab 1.131.0, Google Chrome stable in KasmVNC 1.5.2, Caddy 2.11.9,
iroh-gateway 0.6.4, Node.js 24.22.3.

**Assets**
- `install.sh`: the installer (Ubuntu 24.04, x86_64 or arm64)
- `agentbox-linux-x64`, `agentbox-linux-arm64`: the box binary
- `agentbox-darwin-arm64`, `agentbox-darwin-x64`: `agentbox connect` for your laptop
- `SHA256SUMS`
