# 0021 – Self-update with health-gated rollback

- Status: accepted
- Date: 2026-12-07

## Context

A box is updated by running the installer again (`install.sh`, then `agentbox up`). Hosted boxes
have no console and must stay current without the customer (#16). An update that breaks a box must
not leave it broken: a hosted customer cannot repair it, and a self-hoster should not have to.

## Decision

`sudo agentbox update [--version X] [--check]`, in `apps/agentbox/src/host/update.ts`:

1. **Pick the release.** Without `--version`, the latest release: `SHA256SUMS(.minisig)` from GitHub's
   `releases/latest/download/` (newest non-prerelease; `<base>/latest/` on a mirror), with the
   version taken from the signed trusted comment. It never moves backwards; `--version` may (that is
   the manual downgrade).
2. **Verify** (ADR 0020): signature with the release key compiled into the running binary, the
   version in the trusted comment, then the binary's sha256 from `SHA256SUMS`. A failure here changes
   nothing.
3. **Keep the way back.** The previous binary stays in `/opt/agentbox/releases/<old>/`. The config
   server is stopped and the SQLite database (with `-wal`/`-shm`) copied to
   `/var/lib/agentbox/update/`: the new version may migrate it.
4. **Install** with the new binary's own `up` (`/opt/agentbox/releases/<new>/agentbox up --listen
   <current mode>`), so new pins, units and config come from the new version, exactly like a manual
   upgrade.
5. **Health gate:** `up` exits 0, then within 3 minutes every agentbox unit is active, `/healthz`
   answers and the config server's process is the new binary; the check must still pass 15 s later
   (a restart loop fails it).
6. **Rollback** on any failure: stop the config server, put the database copy back, run the previous
   binary's `up` (which points `current` back at it and rewrites units and config), check health
   again. Outcome `rolled-back` (exit 1) or, if even that fails, `failed` (exit 1, run `agentbox up`
   and `agentbox doctor`).
7. **Report:** the outcome goes to stdout (the journal for the timer) and
   `/var/lib/agentbox/update/last.json`. A hosted box reports its version to the control plane
   through the existing reporter, which posts as soon as the config server starts, so the control
   plane sees the new version, or the old one after a rollback. After a successful update, releases
   other than the new and the previous one are deleted.

**Daily timer:** `agentbox-update.timer` (03:00 plus up to 2 h random delay, persistent) runs
`agentbox-update.service` (oneshot, root, not part of `agentbox.target`, because the `up` it runs
restarts that target's units). `agentbox up` enables it on hosted boxes; self-hosters opt in with
`agentbox update --auto on` (`off` disables it, also on a hosted box). One update runs at a time
(`/run/lock/agentbox-update.lock`).

## Consequences

- Only signed releases can be installed this way; before the owner sets the release key,
  `agentbox update` refuses and the installer stays the way to upgrade.
- The rollback restores agentbox's own database only. Hermes' and Hermes UI's data are not copied:
  their versions are pinned and changed only by an agentbox release, and their own upgrades are
  expected to keep old data readable (the upgrade e2e checks that). Companion files of the newer
  version stay in `/opt/agentbox/vendor/` unused after a rollback.
- Changes made between the database copy and a rollback are lost (the config server is stopped
  during the update, so these are only the new version's own migrations).
- "Latest" means the newest non-prerelease GitHub release; while only release candidates exist, the
  lookup answers 404 and the timer's run fails without changing anything. Release candidates are
  installed with `--version`. The control plane choosing a box's version is later work.
