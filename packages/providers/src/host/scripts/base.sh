#!/usr/bin/env bash
# base.sh — OS packages, users and directories for agentbox (run as root, idempotent).
set -euo pipefail
log() { printf '[base] %s\n' "$*"; }
[ "$(id -u)" -eq 0 ] || { echo "run as root" >&2; exit 1; }
export DEBIAN_FRONTEND=noninteractive

PKGS=(ca-certificates curl git jq tmux openssl iptables iproute2 openssh-client sudo unzip xz-utils
      python3 gnupg xdg-utils fonts-noto-core libatomic1 lbzip2 procps)
missing=()
for p in "${PKGS[@]}"; do dpkg-query -W -f='${Status}' "$p" 2>/dev/null | grep -q 'install ok installed' || missing+=("$p"); done
if [ "${#missing[@]}" -gt 0 ]; then
  log "apt install ${missing[*]}"
  apt-get -o DPkg::Lock::Timeout=600 update -qq
  apt-get -o DPkg::Lock::Timeout=600 install -y -qq --no-install-recommends "${missing[@]}" >/dev/null
fi
# Users (ADR 0018):
#   agentbox        config server: database, secret store, CLI token (home /var/lib/agentbox)
#   agentbox-agent  Hermes, Paseo and its agents, Hermes UI, the browser: owns /home/agentbox; not in
#                   the agentbox group, so /etc/agentbox and the server's data are out of its reach
#   agentbox-edge   Caddy and the iroh gateway
id agentbox >/dev/null 2>&1 || useradd --uid "${AGENTBOX_UID:-10001}" --user-group --no-create-home \
  --home-dir /var/lib/agentbox --shell /bin/bash agentbox
getent passwd agentbox-agent >/dev/null || \
  useradd --system --user-group --no-create-home --home-dir /home/agentbox --shell /bin/bash agentbox-agent
getent passwd agentbox-edge >/dev/null || \
  useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin agentbox-edge
# The gateway reads the access file agentbox renders (group agentbox, 0640).
id -nG agentbox-edge | tr ' ' '\n' | grep -qx agentbox || usermod -aG agentbox agentbox-edge

# Upgrade of a box where the agents ran as agentbox: stop everything that ran as agentbox (Paseo's
# agents outlive their unit) and hand the agents' files over. `agentbox up` starts the new units.
AGENT_DATA=(/home/agentbox /var/lib/agentbox/chrome-profile /var/lib/agentbox/hermes-ui)
if [ -d /home/agentbox ] && [ "$(stat -c %U /home/agentbox)" != agentbox-agent ]; then
  log "moving the agents to agentbox-agent"
  if [ -d /run/systemd/system ]; then
    systemctl stop agentbox-config agentbox-hermes-ui agentbox-hermes agentbox-paseo agentbox-chrome \
      agentbox-kasmvnc 2>/dev/null || true
  fi
  pkill -KILL -u agentbox 2>/dev/null || true
fi
[ "$(getent passwd agentbox | cut -d: -f6)" = /var/lib/agentbox ] || usermod -d /var/lib/agentbox agentbox
# Ownership, also after a reinstall over kept data (`agentbox uninstall` without --purge).
own() { # own <user> <path...>
  local u=$1 d
  shift
  for d in "$@"; do
    [ -e "$d" ] || continue
    find "$d" -xdev \( ! -user "$u" -o ! -group "$u" \) -exec chown -h "$u:$u" {} +
  done
}
own agentbox-agent "${AGENT_DATA[@]}"
own agentbox /var/lib/agentbox/state /var/lib/agentbox/secrets /var/lib/agentbox/cache \
  /var/lib/agentbox/iroh-access
own agentbox-edge /var/lib/agentbox/iroh /var/lib/agentbox/caddy

install -d -m 0755 /opt/agentbox /opt/agentbox/vendor /opt/agentbox/releases /usr/local/lib/agentbox
# Config, env files, TLS key: root plus the agentbox group (config server, Caddy).
install -d -m 0750 -g agentbox /etc/agentbox
# Traversable (agents test browser.lock, Caddy and the gateway reach their dirs), not listable.
install -d -m 0711 /var/lib/agentbox
install -d -o agentbox -g agentbox -m 0700 /var/lib/agentbox/state /var/lib/agentbox/secrets \
  /var/lib/agentbox/cache
install -d -o agentbox -g agentbox -m 0750 /var/lib/agentbox/iroh-access
install -d -o agentbox-edge -g agentbox-edge -m 0700 /var/lib/agentbox/iroh /var/lib/agentbox/caddy
# Hermes UI's data and SQLite temp dir (SQLITE_TMPDIR in its unit), the browser profile.
install -d -o agentbox-agent -g agentbox-agent -m 0700 /var/lib/agentbox/chrome-profile \
  /var/lib/agentbox/hermes-ui /var/lib/agentbox/hermes-ui/tmp
install -d -o agentbox-agent -g agentbox-agent -m 0700 /home/agentbox /home/agentbox/.claude-accounts \
  /home/agentbox/.config
install -d -o agentbox-agent -g agentbox-agent -m 0755 /home/agentbox/work
log "ok"
