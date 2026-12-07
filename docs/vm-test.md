# VM-TEST — Agentbox v0.1.0-rc.4 on a clean Proxmox VM

Goal: from an empty Ubuntu 24.04 VM to a first task that a Paseo agent executes, with one install
command, the onboarding, and your phone/laptop paired over iroh. About 30–45 minutes, most of it
logins only you can do.

Release: https://github.com/MaxGierlachowski/agentbox/releases/tag/v0.1.0-rc.4 (pre-release). Installer: https://maxgierlachowski.github.io/agentbox/install.sh

---

## 0. Before you start

- All five repos are merged; Pages serves the installer and the Hermes UI PWA (with `base`, needed
  for phone pairing over iroh). Every companion has its own pre-release; agentbox pins them by sha256.
- Have ready: a Claude subscription (or an Anthropic API key), a GitHub account, a phone, a laptop.
- Want to see it first? `agentbox-plan/video/agentbox-setup.mp4` shows the whole run.

## 1. Create the VM (Proxmox)

1. Download the **Ubuntu Server 24.04 LTS** ISO (`ubuntu-24.04.x-live-server-amd64.iso`) into the
   Proxmox ISO storage (or use the 24.04 cloud image with cloud-init, same result).
2. Create VM: **4 vCPU, 8 GB RAM, 40 GB disk**, CPU type `host`, network `vmbr0` (your LAN bridge),
   VirtIO NIC. No GPU needed.
3. Install Ubuntu: minimal or standard, **enable OpenSSH server**, create your user (e.g. `max`).
   Note the IP shown at the end (or `ip -4 addr` on the console).
4. `ssh max@<vm-ip>` from your laptop. Optional but recommended: take a Proxmox **snapshot** named
   `clean` now, so you can repeat the test from scratch.

## 2. Install (one command)

```sh
curl -fsSL https://maxgierlachowski.github.io/agentbox/install.sh | sudo AGENTBOX_UP=1 sh
```

What you should see (≈5–8 minutes on a fresh VM; Hermes is the longest step):

```
agentbox 0.1.0-rc.4 (linux-x64)
  downloading …/agentbox-linux-x64
  signature ok          (minisign signature on SHA256SUMS, ADR 0020; releases from the first signed one on)
  sha256 ok
  installed /usr/local/bin/agentbox

agentbox up 0.1.0-rc.4 · Ubuntu 24.04.x LTS · amd64

  ✔ Base packages, users, directories            done (…)
  ✔ agentbox 0.1.0-rc.4                          done
  ✔ Node.js 24.22.3                              done
  ✔ Paseo 0.17.3                                 done
  ✔ Claude Code 2.1.330                          done
  ✔ gh 2.105.0 / glab 1.131.0                    done
  ✔ Caddy 2.11.9 / iroh gateway 0.6.4            done
  ✔ KasmVNC 1.5.2 (browser stream)               done
  ✔ Google Chrome                                done
  ✔ Hermes v0.23.3 (takes a few minutes)         done
  ✔ paseo-mcp / hermes-ui / paseo-multi-account / hermes-paseo-bridge
  ✔ Edge config (LAN https://<vm-ip>:8443)       done
  ✔ Services, Firewall and edge, Paseo daemon and plugins, Hermes, Browser, agentbox …

✔ Agentbox is running (9/9 services healthy)
  Open:  https://<vm-ip>:8443/setup/#otp=word-word-word-word-word-word
         (self-signed certificate, SHA-256 AB:CD:…)
  or:    ssh -L 8080:127.0.0.1:8080 max@<vm-ip>  →  http://localhost:8080/setup/#otp=…
  One-time code: word word word word word word   (valid 60 min · new code: sudo agentbox otp)
```

Check right away (optional): `sudo agentbox up` again → every line `noop`. `agentbox doctor` → all ✔.

## 3. Claim the box

1. Open the printed `https://<vm-ip>:8443/setup/#otp=…` URL on your laptop.
2. The browser warns about the certificate. Compare the SHA-256 fingerprint in the certificate
   details with the one printed on the console, then continue (Chrome: "Advanced → Proceed").
3. Screen **Claim**: the code is prefilled. Enter name, e-mail, a password (12+ characters).
   → you are signed in; `/setup` now returns 404 forever (new code: `sudo agentbox otp` only works
   before the claim; forgot the password: `sudo agentbox reset-owner`).

## 4. Onboarding (each step can be skipped and re-run later from Settings)

| Step | What you do | What you should see |
|---|---|---|
| **Connect AI** | "Add Claude account" → open the link → sign in on claude.ai → copy the `code#state` shown → paste. Repeat for a 2nd account (multi-account). Or only an Anthropic API key. No second sign-in for Hermes: it uses the default account (or the key) by itself | Accounts turn **Ready**; "Hermes model" shows **Checking**, then **Ready**; `grep CLAUDE_CONFIG_DIR ~agentbox/.hermes/.env` names the default account's directory |
| **Who are you** | Pick roles (e.g. Developer + Manager), one line about your work, timezone, language | — |
| **Your toolkit** | Review the preselected skills/MCPs/CLIs, search the library (e.g. "linear", "postgres"), add/remove | gh/glab start installing in the background |
| **Your SOUL** | Read the composed SOUL; edit "About you" | Box facts block is read-only |
| **Connect accounts** | GitHub card → copy the code → open github.com/login/device → approve. GitLab likewise if selected. OAuth MCPs (Gmail, Slack…) → "Connect" → finish the consent **in the box browser panel** | Cards turn green "signed in as @you" |
| **SSH & repos** | Generate key → "Add to GitHub"; pick 1–2 repos → Clone | Key appears in GitHub → Settings → SSH keys; clone log runs |
| **Your agents** | AI drafts 1–3 profiles (e.g. Reviewer, Inbox) → accept/edit | Profiles created (`hermes profile list` on the VM) |
| **Browser logins** | The box's Chrome streams in the page. Turn on "Take control", log in to sites your agents should use (GitHub, Google…), then "Done" | Logins persist (Chrome profile on the box) |
| **Install & hand-off** | Apply → watch the run log → **Open Hermes UI** | Hermes UI opens at `/hermes/` with the first task prefilled |

## 5. First task (the definition of done)

In Hermes UI, send the prefilled task (e.g. "Clone one of my repos and have a Paseo agent
summarize its architecture and open TODOs").

Expected: Hermes plans, calls the `paseo` MCP to start a Claude Code agent in
`~/work/github.com/<you>/<repo>`; the agent shows up on the board; when its turn ends, a
`[paseo]` follow-up appears **in the same Hermes session** (hermes-paseo-bridge) and Hermes reports.

On the VM you can watch: `sudo -iu agentbox paseo ls` (agents), `journalctl -u agentbox-hermes -f`.

## 6. Multi-account

Config UI → Settings → AI accounts → "Make default" on the 2nd account. New Paseo agents use it
(`sudo -iu agentbox paseo-claude-accounts list`). Per-agent pinning is not in v1 (STATUS.md, decision 5).

## 7. Pair your laptop (iroh)

1. Download `agentbox-darwin-arm64` (or `-darwin-x64`, `-linux-x64`) from the release, `chmod +x`, move to `/usr/local/bin/agentbox`.
   macOS: `xattr -d com.apple.quarantine /usr/local/bin/agentbox` (unsigned binary).
2. Config UI → Devices → **Pair a device** → copy the `agentbox connect <id> --code <code>` command.
3. Run it on the laptop. Expected: `Pairing … paired`, then `✔ Your box is on http://localhost:8080`
   (`path: direct` on the same LAN, `relay` from elsewhere).
4. Open http://localhost:8080 → config UI (signed in as your device), `/hermes/`, Browser — all over iroh.
5. Next time just run `agentbox connect`.
6. Revoke in Devices → the laptop loses access immediately.

## 8. Pair your phone

a) **LAN (works now):** open `https://<vm-ip>:8443/hermes/` on the phone, accept the certificate, sign in.
b) **iroh, browser:** Devices → Pair a device → scan the QR with the phone's camera →
   the Hermes UI PWA opens and pairs → "Add to Home Screen". Works from anywhere (mobile data).
   Send a task from the phone.
c) **iroh, Hermes UI phone app:** Devices → Pair a device (Phone tab) → in the app's pairing screen
   **Scan QR code** and scan it (or copy the link from the **App** tab and paste it, **Connect**).

## 8b. Pair the Hermes UI desktop app (macOS)

Needs the desktop app from hermes-ui `desktop-spike-12` / `v0.4.0-rc.1` or newer (older builds ignore
the box's base path).

1. Config UI → Devices → **Pair a device** → **App** tab → copy the link
   (`https://…/#iroh=…&pair=…&base=/hermes`). It is valid for 10 minutes and once.
2. Desktop app: if it is connected to a local backend, Settings → **Forget connection** (this also
   stops its built-in backend; nothing on the Mac is deleted).
3. Paste the link into **Paste pairing link** → **Connect**. Expected: "Device paired", then the box's
   board. The device shows up in Devices as "Desktop app · Hermes UI".
4. Back to the local backend at any time: Forget connection → **Backend on this machine** or
   **Start built-in backend**.

## 9. Automatic checks (optional)

From your laptop (needs ssh + passwordless sudo on the VM, `jq`, the agentbox binary from step 7):

```sh
git clone -b v1 https://github.com/MaxGierlachowski/agentbox && cd agentbox
VM=max@<vm-ip> ./e2e/vm/acceptance.sh health isolation claim browser idempotent iroh reboot
```
(Run `install` too on a fresh snapshot; skip `claim` if you already claimed in the UI.)

`isolation` runs `e2e/vm/isolation.sh` on the box (ADR 0019); by hand:
`ssh max@<vm-ip> sudo bash -s < e2e/vm/isolation.sh`. It checks that Hermes, Hermes UI, Paseo, Chrome
and KasmVNC run as `agentbox-agent`; that this user can read nothing in `/etc/agentbox`,
`/var/lib/agentbox/{state,secrets}` or `/run/agentbox`; that 169.254.169.254 is refused for it; and
that `agentbox api` as the agent gets only the agent procedures (`devices.list` → "Not available to
agents"). Spot check yourself: `sudo -u agentbox-agent cat /var/lib/agentbox/state/agentbox.db` must
fail with "Permission denied".

## 10. Troubleshooting

| Symptom | Check / fix |
|---|---|
| Install stops at a step | Re-run `sudo agentbox up` (it resumes; `AGENTBOX_VERBOSE=1` shows script output). Logs: `journalctl -u 'agentbox-*' -n 200` |
| "not all services healthy" | `agentbox doctor`; `systemctl status agentbox-<name>` |
| OTP expired / lost | `sudo agentbox otp` (prints a new link); `/var/lib/agentbox/first-run.txt` has the last one |
| Forgot password | `sudo agentbox reset-owner` → open the printed `/reset/#otp=…` link |
| Browser shows "connection refused" on :8443 | VM has a public IP → loopback mode; use the printed SSH tunnel, or `sudo agentbox up --listen lan` |
| LAN IP changed (DHCP) | `sudo agentbox up` (new certificate, new fingerprint) — or give the VM a DHCP reservation |
| Hermes test fails | Settings → AI: model and login; on the VM `sudo -iu agentbox-agent hermes chat -q hi` |
| Claude login "code wasn't accepted" | Copy the full `code#state`, within a few minutes; start the login again |
| gh card never turns green | Approve on github.com/login/device within 15 min; retry the card |
| Box browser blank | `systemctl restart agentbox-kasmvnc` (Chrome follows); Chrome crashing under AppArmor → `journalctl -u agentbox-chrome` |
| `agentbox connect` hangs | Box offline from the relay? `curl -s 127.0.0.1:8090/status` on the VM shows `online`; corporate networks may block UDP (relay still works over HTTPS) |
| Phone pairing link opens an old app | Reload the PWA (it caches) |
| App pairs but the board stays empty / 404 | The app is older than hermes-ui 0.4.0-rc.1 (no `base` support): update it |
| `/hermes/` shows "disk I/O error" (rc.3 with a large state.db) | Fixed in rc.4 (#31): `sudo agentbox up` after updating |
| An agent gets "Permission denied" on a file it needs | Files in `/home/agentbox` must belong to `agentbox-agent`: `sudo agentbox up` re-applies ownership. Files you copied in as root: `sudo chown -R agentbox-agent: /home/agentbox/<path>` |
| `agentbox api` as an agent: "Not available to agents" | By design (ADR 0019): device pairing, codes, password and keys are for the owner in the config UI |

## 11. What was verified before you got this (and what only you can verify)

Verified automatically for v0.1.0-rc.4 (arm64 systemd container, see `e2e/upgrade/`, `e2e/vm/app-pairing.ts`):
- Upgrade rc.3 → rc.4 with a foreign 1.2 GB Hermes home (own SOUL, 6 profiles, 70 cron jobs,
  150 000 cron/webhook runs, Hermes UI board/inbox/media): rc.3 answers `/hermes/api/sessions` with
  "disk I/O error" (#31); after `agentbox up` nothing of the home changed, the board shows the chats
  (no cron runs), hand-moved cards, drafts and the inbox survived, notify works from box scripts,
  a second `up` is a noop.
- The Hermes UI app (web build of the desktop app) paired over iroh with the box's App link in
  Chromium and WebKit, desktop and phone size, and showed the box's board; revoke removes them.

Earlier (v0.1.0-rc.3):
- The exact one-liner from the GitHub release on a clean Ubuntu 24.04 arm64 systemd container:
  9/9 healthy, then the real config UI driven end to end (`e2e/vm/ui-smoke.ts`) up to Hermes UI with
  the first task, and a laptop paired over iroh with the released macOS binary.

Earlier, in more detail:
- Clean Ubuntu 24.04 **arm64** systemd container: `install.sh` → `agentbox up` (9/9 healthy), second run all `noop`, LAN claim with OTP, `/setup` gone, login redirect, Hermes UI and browser stream behind forward_auth, Hermes UI connected to the Hermes gateway, Hermes sees the paseo MCP tools, Paseo plugins running, bridge receiver on loopback, toolkit install (skills, MCP, CLI via sudo helper), SSH key, SOUL, template profiles, hand-off redirect, login flows show URL/code (claude, Hermes, gh, glab — not completed), `agentbox connect` pairing over iroh (direct path), WebSocket (KasmVNC) over iroh, CSRF guard, revoke.
- **x64** on GitHub's Ubuntu 24.04 VM: same install/up/health/claim/idempotency/doctor (workflow `E2E install (x64)`).
- Each companion repo's own CI (Linux x64 + arm64) and the spikes S1–S9.

Only you can verify (needs your accounts/devices):
- Claude login completion (2 accounts), Hermes answering with your model, a real Paseo agent run and the bridge follow-up in the same session.
- gh/glab device flows, SSH key upload, cloning private repos.
- Site logins in the streamed Chrome (incl. Google from a datacenter/LAN IP), Gmail/Slack MCP OAuth.
- Phone pairing over iroh, latency on mobile data.
- Proxmox-specific bits: real VM firewall/AppArmor, DHCP, reboot behaviour (`acceptance.sh reboot`).

## 12. Upgrade an existing box (rc.3 → rc.4)

Nothing of your Hermes home is replaced: SOUL.md, profiles, cron jobs, memories, sessions and Hermes
UI's data (`/var/lib/agentbox/hermes-ui`: board, inbox, automations, media) stay as they are.

```sh
ssh <you>@<box>
curl -fsSL https://maxgierlachowski.github.io/agentbox/install.sh | sudo AGENTBOX_UP=1 sh
```

Expected: `hermes-ui 0.4.0 … done`, `Hermes (config, MCP, bridge, skills) … done`,
`✔ Agentbox is running (9/9 services healthy)`, `(already claimed)`. Then:

- `https://<box>/hermes/` shows the board with your chats (not only cron runs), Inbox and Automations.
- Drop-ins from an rc.3 hotfix (`/etc/systemd/system/agentbox-hermes-ui.service.d/*.conf` with
  `SQLITE_TMPDIR`) are no longer needed; remove them with `sudo rm -r …service.d && sudo systemctl
  daemon-reload && sudo systemctl restart agentbox-hermes-ui`. The same goes for a patched hermes-ui
  0.3.0 store (the new version is a separate directory under `/opt/agentbox/vendor/hermes-ui/`).
- Scripts and cron jobs on the box can post to the inbox: `$HERMES_HOME/.env` now has
  `HERMES_UI_NOTIFY_TOKEN` and `HERMES_UI_NOTIFY_URL` (an existing token there is kept), e.g.
  `curl -H "Authorization: Bearer $HERMES_UI_NOTIFY_TOKEN" -d '{"title":"Backup done"}' "$HERMES_UI_NOTIFY_URL"`.
- Onboarding (if you run it again) never overwrites your own SOUL.md; Reset keeps it as
  `SOUL.md.before-agentbox`.

## 13. Try a pre-claimed (hosted) box

What Agentbox Cloud does on a new server, by hand on any fresh Ubuntu 24.04 VM (ADR 0016). You
need the repo with `bun install` somewhere (your laptop is fine) to play the control plane.

```sh
# Laptop, in the repo: keys, cloud.toml, a claim token for box_e2e and a callback token.
mkdir -p /tmp/cloud && bun e2e/vm/cloud-fixture.ts init /tmp/cloud
scp /tmp/cloud/{cloud.toml,claim.jwt,callback.token,edge.id} <you>@<vm>:
```

The callback URL in `cloud.toml` is `http://127.0.0.1:9999/…`: to see the reports, run
`bun e2e/vm/cloud-fixture.ts serve /tmp/cloud` on the VM itself (or edit the URL before copying).

```sh
# VM: put the files where cloud-init writes them, install without `up`, then the cloud `up`.
sudo install -D -m 0644 cloud.toml /etc/agentbox/cloud.toml
sudo install -D -m 0600 claim.jwt /run/agentbox/claim.jwt
sudo install -D -m 0600 callback.token /run/agentbox/callback.token
curl -fsSL https://maxgierlachowski.github.io/agentbox/install.sh | sudo sh
sudo agentbox up --claim-token /run/agentbox/claim.jwt --trusted-device "$(cat edge.id)"
```

Expected: `Cloud claim (owner, trusted edge) … done`, `Claimed through Agentbox Cloud`, no one-time
code, nothing on `:8443` (`ss -tln`), `/setup/` answers 404, `/run/agentbox/claim.jwt` and
`callback.token` are gone. The owner (`owner@example.org`) has no password: `sudo agentbox
reset-owner` sets one for the SSH tunnel; `sudo agentbox otp` refuses. Without a running edge, the
edge identity can be tried as the gateway's user on the iroh listener:

```sh
T=$(bun e2e/vm/cloud-fixture.ts edge /tmp/cloud)   # on the laptop; valid for 60 s
sudo -u agentbox-edge curl -s -H "X-Iroh-Remote-Id: $(cat edge.id)" \
  -H "X-Agentbox-Edge-Identity: $T" http://127.0.0.1:8081/api/rpc/auth/me
```

CI does all of this in the `cloud` job of `.github/workflows/e2e-install.yml`.

## 14. Agents as their own user, uninstall (rc.6)

From rc.6 the agents run as `agentbox-agent` (ADR 0019). Upgrading with the command from §12 moves
everything over by itself: `agentbox up` stops the old services once, hands `/home/agentbox`, the
browser profile and Hermes UI's data to `agentbox-agent`, moves `agentbox`'s home to
`/var/lib/agentbox`, and starts the services again. Expected: 9/9 healthy, and a second `sudo agentbox
up` is a noop. Then run the `isolation` check from §9. For a shell as the agents: `sudo -iu
agentbox-agent` (before: `sudo -iu agentbox`).

Remove agentbox:

```sh
sudo agentbox uninstall            # asks first; keeps /var/lib/agentbox, /etc/agentbox, /home/agentbox
sudo agentbox uninstall --purge    # also deletes that data (owner account, Hermes home, repos)
```

Add `--yes` to skip the question. apt packages (KasmVNC, Chrome, gh, glab, base tools) stay. A
reinstall with the one-liner over kept data picks it up again: same owner, same Hermes home, no new
claim.

## 15. Backups and restore (#17)

Nightly backups are on after `agentbox up` (ADR 0023):

```sh
systemctl list-timers agentbox-backup.timer   # next run: 03:00 plus up to 2 h
sudo agentbox backup --now                    # one now (Chrome restarts for a few seconds)
sudo agentbox backup                          # list them
sudo agentbox doctor | grep -i backup         # "Last backup … (… MB), N kept"
```

Expected: `/var/lib/agentbox/backups/agentbox-<date>-<time>.tar.gz.age`, starting with
`age-encryption.org/v1` (`sudo head -c 21 <file>`), unreadable for `sudo -u agentbox-agent cat <file>`.
Settings → Backups shows the same.

Restore: change something (e.g. `sudo -u agentbox-agent sh -c 'echo x >> /home/agentbox/.hermes/SOUL.md'`),
then

```sh
sudo agentbox restore agentbox-<date>-<time>.tar.gz.age   # asks; --yes skips the question
```

Expected: services stop, the files come back, `agentbox up` ends with 9/9 healthy, the change is gone,
you are still signed in (sessions are in the database) and paired devices still connect.

On another box: add your age public key (`age-keygen` prints it) to `/etc/agentbox/config.toml` before
the backup:

```toml
[backup]
recipients = ["age1…"]
```

then on the new box, after the one-liner: `sudo agentbox restore <file> --identity <your key file>`.
Stop the old box first: both would use the same iroh identity.

CI does the same-box round trip in the `install` job of `.github/workflows/e2e-install.yml`.

## 16. Update with rollback (rc.6)

`agentbox update` needs a signed release (ADR 0020), so it works from the first signed release on.
On a box installed from it:

```sh
sudo agentbox update --check        # "<version> is available (signature ok)" or "… is up to date"
sudo agentbox update                # newest stable release; or --version 0.1.0-rc.7 for a candidate
cat /var/lib/agentbox/update/last.json
```

Expected: `<new>: signature and sha256 ok`, the `agentbox up` lines of the new version, then
`✔ Updated <old> → <new>`; `agentbox --version` shows the new one and `agentbox doctor` is all ✔.
If the new version does not come up healthy within three minutes, the output ends with
`rolled back to <old>`: the previous binary and the database copy are back and `agentbox doctor`
is all ✔ again. Nightly updates: `sudo agentbox update --auto on` (`systemctl list-timers
agentbox-update.timer`), `--auto off` to stop them; hosted boxes have them on.

Without a signed release at hand, the `update` job of `.github/workflows/e2e-install.yml` shows how
to build three local releases signed with a throwaway key (current, next, broken) and point the box
at them: `sudo AGENTBOX_BASE_URL=file:///srv/rel AGENTBOX_TEST_RELEASE_KEY=<public key> agentbox
update` (the test key works only with a `file://` base URL).

## 17. Bake an image (hosted boxes)

On a fresh Ubuntu 24.04 server (the same type the boxes use, e.g. Hetzner with 8 GB):

```sh
curl -fsSL https://maxgierlachowski.github.io/agentbox/install.sh | sudo sh
sudo agentbox up --bake
sudo poweroff                       # then take the snapshot in the provider's console
```

Expected: every install step `done`, then `Scrub for the image … done` and `Baked: everything is
installed and no box identity is left`. Before powering off you can check: `/etc/machine-id` is
empty, `/etc/agentbox` and `/var/lib/agentbox/{state,secrets,iroh}` are empty, no
`/etc/ssh/ssh_host_*` (with cloud-init), `systemctl is-enabled agentbox.target` says it is not
enabled. Do not reboot the server: create boxes from the snapshot instead.

Two servers from the snapshot, each with the hosted first boot from §13 (`agentbox up --claim-token
… --trusted-device …`): both reach `9/9 services healthy` and differ in `/etc/machine-id`, the
endpoint id (Devices → Pair), `sudo sha256sum /etc/agentbox/secrets/* /var/lib/agentbox/iroh/gateway.key`
and their SSH host key fingerprints. CI does the same with containers (`bake` job).

Memory limits (every box): `systemctl show agentbox-paseo -p MemoryHigh -p MemoryMax` shows 40% and
50% of the RAM in bytes; `swapon --show` lists `/agentbox.swap` on a machine that had no swap.
