#!/usr/bin/env bash
# base.sh — OS packages, service users and directories for agentbox (run as root, idempotent).
set -euo pipefail
log() { printf '[base] %s\n' "$*"; }
[ "$(id -u)" -eq 0 ] || { echo "run as root" >&2; exit 1; }
export DEBIAN_FRONTEND=noninteractive

PKGS=(ca-certificates curl git jq tmux openssl iptables iproute2 openssh-client sudo unzip xz-utils
      python3 gnupg xdg-utils fonts-noto-core libatomic1 lbzip2)
missing=()
for p in "${PKGS[@]}"; do dpkg-query -W -f='${Status}' "$p" 2>/dev/null | grep -q 'install ok installed' || missing+=("$p"); done
if [ "${#missing[@]}" -gt 0 ]; then
  log "apt install ${missing[*]}"
  apt-get -o DPkg::Lock::Timeout=600 update -qq
  apt-get -o DPkg::Lock::Timeout=600 install -y -qq --no-install-recommends "${missing[@]}" >/dev/null
fi

# After an update Ubuntu restarts every service that uses a new library, also while Ace and the coding
# agents work. Ours wait for a quiet moment at night instead (`agentbox host apply restart-outdated`).
install -d -m 0755 /etc/needrestart/conf.d
echo '$nrconf{override_rc}{qr(^agentbox-)} = 0;' > /etc/needrestart/conf.d/agentbox.conf

# Service user (agents, Hermes, Paseo, browser) and edge user (Caddy, iroh-gateway).
id agentbox >/dev/null 2>&1 || useradd --uid "${AGENTBOX_UID:-10001}" --user-group --create-home --shell /bin/bash agentbox
getent passwd agentbox-edge >/dev/null || \
  useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin agentbox-edge
# The gateway reads the access file agentbox renders (group agentbox, 0640).
id -nG agentbox-edge | tr ' ' '\n' | grep -qx agentbox || usermod -aG agentbox agentbox-edge

install -d -m 0755 /opt/agentbox /opt/agentbox/vendor /opt/agentbox/releases /etc/agentbox /usr/local/lib/agentbox
install -d -m 0755 /var/lib/agentbox
install -d -o agentbox -g agentbox -m 0700 /var/lib/agentbox/state /var/lib/agentbox/secrets \
  /var/lib/agentbox/chrome-profile /var/lib/agentbox/hermes-ui /var/lib/agentbox/cache
# agentbox-ui's SQLite temp dir (SQLITE_TMPDIR in its unit; ProtectSystem=strict leaves no other).
install -d -o agentbox -g agentbox -m 0700 /var/lib/agentbox/hermes-ui/tmp
install -d -o agentbox -g agentbox -m 0750 /var/lib/agentbox/iroh-access
install -d -o agentbox-edge -g agentbox-edge -m 0700 /var/lib/agentbox/iroh /var/lib/agentbox/caddy
install -d -o agentbox -g agentbox -m 0755 /home/agentbox/work
install -d -o agentbox -g agentbox -m 0700 /home/agentbox/.claude-accounts /home/agentbox/.config

# Cloud images have no swap: one hungry build of a coding agent would get Ace or the browser killed.
# Skipped with less than 20 GB free, and where swap is not allowed (containers).
if [ -z "$(swapon --noheadings --show)" ] && [ ! -e /swapfile ] \
  && [ "$(df --output=avail -BG / | tail -1 | tr -dc 0-9)" -ge 20 ]; then
  if fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile; then
    echo '/swapfile none swap sw 0 0' >> /etc/fstab
    echo 'vm.swappiness = 10' > /etc/sysctl.d/60-agentbox-swap.conf
    sysctl -q -p /etc/sysctl.d/60-agentbox-swap.conf || true
    log "4 GB of swap"
  else
    rm -f /swapfile
  fi
fi
log "ok"
