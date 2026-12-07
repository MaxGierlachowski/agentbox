#!/usr/bin/env bash
# swap.sh — a swap file for machines without swap (ADR 0022): half the RAM, 1 to 4 GB, so a burst of
# coding agents or Chrome tabs slows the box down instead of OOM-killing it. Root, idempotent.
# Machines that already have swap, too little disk or no permission (containers) are left alone.
set -euo pipefail
log() { printf '[swap] %s\n' "$*"; }
FILE=/agentbox.swap

if [ -n "$(swapon --noheadings --show=NAME 2>/dev/null)" ]; then
  log "swap already active: $(swapon --noheadings --show=NAME | tr '\n' ' ')"
  exit 0
fi
mem_mb=$(awk '/^MemTotal:/ { print int($2 / 1024) }' /proc/meminfo)
size_mb=$((mem_mb / 2))
[ "$size_mb" -le 4096 ] || size_mb=4096
[ "$size_mb" -ge 1024 ] || size_mb=1024
free_mb=$(df -Pm / | awk 'NR == 2 { print $4 }')
if [ "$free_mb" -lt $((size_mb + 10240)) ]; then
  log "skipped: ${free_mb} MB free on /, want $((size_mb + 10240))"
  exit 0
fi
if [ ! -f "$FILE" ]; then
  fallocate -l "${size_mb}M" "$FILE" 2>/dev/null || dd if=/dev/zero of="$FILE" bs=1M count="$size_mb" status=none
  chmod 0600 "$FILE"
  mkswap "$FILE" >/dev/null
fi
if ! swapon "$FILE" 2>/dev/null; then
  log "skipped: swapon is not permitted here (container?)"
  rm -f "$FILE"
  exit 0
fi
grep -q "^$FILE " /etc/fstab || echo "$FILE none swap sw 0 0" >>/etc/fstab
echo "vm.swappiness = 10" >/etc/sysctl.d/60-agentbox-swap.conf
sysctl -q -p /etc/sysctl.d/60-agentbox-swap.conf || true
log "ok: ${size_mb} MB in $FILE"
