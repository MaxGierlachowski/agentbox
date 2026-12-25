# 0022 – Daily backups with restore in the panel

- Status: accepted
- Date: 2026-12-25

## Context

The pricing page promises backups for hosted boxes, but nothing made any. Competing hosts offer
daily backups with one click to restore.

## Decision

- Hetzner's own server backups: the whole disk, once a day, the last seven days. They cost extra (20% of the
  server price when this was written) and are deleted together with the server.
- The janitor turns them on for every running server that does not have them yet, so a failed call
  repairs itself and boxes from before this change get them too.
- Owners and admins see the backups on the box card. A restore overwrites the disk of the same server
  (`rebuild` with the backup image), so the address, the paired devices and the subscription stay.
  It needs the typed box name, and only backups of that very server are accepted.
- The box runner (staging on Proxmox) has no backups; its boxes do not show the button.

## Consequences

- The disk is copied while the system runs: like after a power cut, not like after a shutdown.
- Restoring is not tested against the real Hetzner API yet, only against its documented requests.
