# 0020 – Nightly encrypted backups on the box

- Status: accepted
- Date: 2026-12-07

## Context

A box holds months of work that exists nowhere else: Hermes sessions, memories, SOUL and skills,
Paseo state, the owner's account and devices, sign-ins (Claude, gh, glab, sites in the browser) and
the repos the agents work in. A broken upgrade, a bad agent run or a deleted file loses it (#17). The
hosted offer needs the same on every box before launch (cloud.md B7).

## Decision

`agentbox backup --now` (root) writes one file, `/var/lib/agentbox/backups/agentbox-<UTC time>.tar.gz.age`:
a gzipped tar, encrypted with age. `agentbox-backup.timer` runs it nightly at 03:00 plus a random
delay of up to two hours (`Persistent=true`: a box that was off catches up). `agentbox up` installs
and starts the timer; it is on by default.

**What goes in** (`apps/agentbox/src/backup/plan.ts`, `ROOTS`):

| Tree | Notes |
| --- | --- |
| `/etc/agentbox` | config, env files, TLS key, persistent secrets |
| `/var/lib/agentbox/{state,secrets,iroh,iroh-access}` | database, age secret store, the gateway's iroh identity (paired devices keep working) |
| `/var/lib/agentbox/hermes-ui` | without `tmp/`, logs, caches |
| `/var/lib/agentbox/chrome-profile` | without caches, `Crashpad`, `Safe Browsing`, `Singleton*` locks |
| `/home/agentbox` | Hermes home (sessions, memories, SOUL, skills, config), Paseo home, Claude/gh/glab sign-ins, SSH keys, `work/` |

Left out everywhere: `node_modules`, `__pycache__`, `.venv`. Outside `work/`: directories with
"cache" in the name, `logs/`, `*.log`. Hermes' tool store and dependency environments
(`.hermes/tools`, `.hermes/installs`, about 2 GB) are not data; `agentbox up` installs them. Caddy's
state and agentbox's `cache/` are rebuilt.

**Consistency.** Every SQLite file (found by its header) goes in as an online snapshot
(`VACUUM INTO`, a 10 s busy timeout) instead of the live file and its `-wal`/`-shm`; this covers
agentbox's database, Hermes' `state.db` and Hermes UI's database while they run. SQLite, running as
root, gives any `-wal`/`-shm` it creates the database's owner, so the services keep their files. A
database that cannot be snapshotted goes in as is, with a warning. Other files are copied live; tar
exit 1 (a file changed while read) is a warning.

**The browser is paused, not copied live.** Chrome keeps its cookie and login stores open with
exclusive locks and flushes them lazily, so a live copy can miss or tear the sign-ins the owner made.
The backup stops `agentbox-chrome` (its `ExecStop` closes Chrome through CDP, which flushes the
stores), copies the profile minus caches into a staging directory (a few seconds), and starts Chrome
again; tar then reads the copy. If the browser lock is set (someone is signing in through the
stream), the profile is left out of that night's backup with a warning instead.

**Keys.** Each archive is encrypted to:

1. the box key: an age X25519 identity in the secret store (`backup.identity`), made by the config
   server on the first backup. `agentbox backup` asks for its public half (`admin.backupRecipient`,
   CLI token only) and caches it for nights when the server is down. Only the server writes the store;
   root reads the identity for a restore. A restore on the same box needs nothing else.
2. optionally the owner's own age public keys, `[backup] recipients = ["age1…"]` in
   `/etc/agentbox/config.toml`. Only the owner's matching identity can then restore on another machine
   (`--identity <file>`), even if the box is gone.

The archives are root-only (0600 in a 0700 directory): agents (`agentbox-agent`) and the config server
cannot read them. The age header is the only plaintext.

**Rotation.** After each backup: keep the newest backup of each of the last 7 days that have one and
the newest of each of the last 4 weeks (Monday to Sunday, UTC); delete the rest.

**Status.** `agentbox backup` writes `/var/lib/agentbox/backup-status.json` (0640 root:agentbox: last
time, size, count, total, owner key, last error, warnings). The server reads it for `system.backups`
(Settings → Backups, with the timer's next run) and the `backup` check of `agentbox doctor`, which warns
if there is none, the last attempt failed, the last one is older than 48 h or the timer is off.

**Restore** (`agentbox restore <file> [--identity <file>] [--yes]`): decrypt and unpack into
`/var/lib/agentbox/backups/.restore` first (a wrong key or a broken file changes nothing), show the
backup's host and date, ask (unless `--yes`), stop the agentbox units and the timer (the firewall
stays), end the agent user's processes, and per tree in the archive: delete what a backup would have
taken but the archive lacks (files made later, stale `-wal`), then copy the archive's files over with
owners and modes. Caches and tool stores stay. Last, `agentbox up --listen <restored mode>`
re-applies ownership (ADR 0019) and config and starts everything.

**Off-box copies** are out of scope for now. `BackupUploader` in `backup/command.ts` is the seam: an
uploader gets the finished encrypted file; the list is empty.

## Consequences

- Restores are whole-box and point-in-time; there is no per-file restore yet (`tar` on the decrypted
  stream works by hand: `age -d -i key file | tar -tz`).
- A backup costs disk on the box (typically 7 + 4 archives of a few hundred MB) and a nightly Chrome
  restart of a few seconds.
- Without an owner key, losing the box (disk) loses the backups too. Off-box upload closes this later.
- Restoring a backup on a second box copies the first box's iroh identity: do not run both.
- Files other than SQLite are crash-consistent at best (Hermes and Paseo write JSON atomically).
