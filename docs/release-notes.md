Release candidate 5 of agentbox v1: your own agent box on one Ubuntu 24.04 VM, and now the same agent
stack on a Mac.

Changes since rc.4:
- **The stack on a Mac:** `scripts/bootstrap-mac.sh` sets up Paseo with paseo-mcp, Hermes with its
  gateway, hermes-paseo-bridge in every Hermes profile and Hermes UI as a LaunchAgent, for your own user
  and without a VM. Every step checks first; `--check` only reports, and a run on a Mac that already
  has everything changes nothing. CI runs it on macOS. Details: `docs/mac.md`.
- The Mac path uses the zero-config bridge (hermes-paseo-bridge 0.3.3 finds paseo-mcp 0.8 through its
  local discovery file; no token, no `.env`).
- The box itself is unchanged from rc.4: same pinned companions, only the version number moved.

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
