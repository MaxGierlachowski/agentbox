#!/usr/bin/env bash
# scrub.sh — the end of `agentbox up --bake` (ADR 0022). Removes everything that makes this machine
# one particular box, so that a snapshot of it can boot many. The first boot (`agentbox up …` from
# cloud-init) makes each box's own: agentbox secrets, age identity, iroh key, TLS key, CLI and agent
# tokens, KasmVNC's throwaway key, machine-id and (through cloud-init) SSH host keys. Root.
set -euo pipefail
log() { printf '[scrub] %s\n' "$*"; }
[ "$(id -u)" -eq 0 ] || { echo "run as root" >&2; exit 1; }

systemctl stop agentbox.target 'agentbox-*' 2>/dev/null || true

# agentbox: state and identity. The directories base.sh made stay (empty); install stamps stay.
for d in /etc/agentbox /var/lib/agentbox/state /var/lib/agentbox/secrets /var/lib/agentbox/cache \
  /var/lib/agentbox/iroh /var/lib/agentbox/iroh-access /var/lib/agentbox/caddy \
  /var/lib/agentbox/chrome-profile /var/lib/agentbox/backups /var/lib/agentbox/update; do
  if [ -d "$d" ]; then find "$d" -mindepth 1 -delete; fi
done
rm -rf /var/lib/agentbox/first-run.txt /var/lib/agentbox/backup-status.json /run/agentbox /home/agentbox/.config/agentbox \
  /home/agentbox/.vnc/self.pem /home/agentbox/.vnc/self.key /home/agentbox/.kasmpasswd

# The OS: machine-id (systemd makes a new one on the next boot), snakeoil TLS pair, random seed.
truncate -s 0 /etc/machine-id
if [ -f /var/lib/dbus/machine-id ] && [ ! -L /var/lib/dbus/machine-id ]; then rm -f /var/lib/dbus/machine-id; fi
rm -f /etc/ssl/private/ssl-cert-snakeoil.key /etc/ssl/certs/ssl-cert-snakeoil.pem /var/lib/systemd/random-seed
# cloud-init: the next boot is a new instance, which also makes new SSH host keys. Without
# cloud-init nothing would, and sshd refuses to start without keys: they stay then.
if command -v cloud-init >/dev/null 2>&1; then
  cloud-init clean --logs --seed
  rm -f /etc/ssh/ssh_host_*
else
  log "no cloud-init: SSH host keys kept (remove them and run ssh-keygen -A on each clone)"
fi

# The swap file is made again on the first boot (keeps the snapshot small).
if [ -f /agentbox.swap ]; then
  swapoff /agentbox.swap 2>/dev/null || true
  rm -f /agentbox.swap
  sed -i '\#^/agentbox.swap #d' /etc/fstab
fi

# Logs, caches, shell history.
journalctl --rotate >/dev/null 2>&1 || true
journalctl --vacuum-time=1s >/dev/null 2>&1 || true
find /var/log -type f \( -name '*.gz' -o -name '*.[0-9]' -o -name '*.old' \) -delete
find /var/log -type f -exec truncate -s 0 {} +
apt-get clean
rm -rf /var/lib/apt/lists/* /root/.cache /root/.npm /var/tmp/* /tmp/*
rm -f /root/.bash_history /home/*/.bash_history /root/.lesshst /root/.wget-hsts /root/.python_history
log "ok"
