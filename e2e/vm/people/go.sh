#!/bin/bash
# Starts a check on the box in the background: go.sh relay -> /root/relay.log. LOGIN, HOST, RELAY, RELAY_KEY, SITE and ONLY (names of steps) go along.
cd "$(dirname "$(readlink -f "$0")")" && git pull -q
run="node $1.mjs"; [ -f "$1.sh" ] && [ ! -f "$1.mjs" -o "$1" = door ] && run="bash $1.sh"
systemctl reset-failed "v2-$1" 2>/dev/null
keep=(); for name in LOGIN HOST RELAY RELAY_KEY SITE ONLY; do [ -n "${!name}" ] && keep+=(-E "$name=${!name}"); done
exec systemd-run --unit "v2-$1" --collect --working-directory="$PWD" "${keep[@]}" -E HOME=/root -E NODE_NO_WARNINGS=1 \
  -E PATH=/opt/agentbox/vendor/node/24.22.3/bin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin /bin/bash -c "$run > /root/$1.log 2>&1"
