#!/usr/bin/env bash
# firewall.sh — runtime rules (agentbox-firewall.service, every boot). Idempotent, fails closed.
# - Only the iroh gateway (uid agentbox-edge) may connect to Caddy's iroh ingress :8081: that
#   listener trusts X-Iroh-Remote-Id. It binds 127.0.0.1 only, so the rule is IPv4 (::1 can't reach it).
# - KasmVNC's UDP transport must not face the network.
# - Agents (uid agentbox-agent) must not reach the cloud metadata service: it hands out instance
#   credentials and user data (ADR 0019).
# Rules are inserted at the top of the chain (-I) so earlier ACCEPTs (ufw's loopback rules) can't
# pre-empt them; -C keeps reruns from duplicating them. Any failure exits non-zero.
# `firewall.sh remove` deletes the rules again (`agentbox uninstall`, before the users go).
set -euo pipefail
MODE="${1:-apply}"

rule() { # rule <iptables|ip6tables> <chain> <rule...>
  local ipt=$1
  shift
  if [ "$MODE" = remove ]; then
    command -v "$ipt" >/dev/null || return 0
    while "$ipt" -w -C "$@" 2>/dev/null; do "$ipt" -w -D "$@"; done
    return 0
  fi
  command -v "$ipt" >/dev/null || {
    echo "[firewall] $ipt not found: refusing to run without the agentbox rules" >&2
    exit 1
  }
  "$ipt" -w -C "$@" 2>/dev/null || "$ipt" -w -I "$@"
}

rule iptables OUTPUT -o lo -p tcp --dport 8081 -m owner ! --uid-owner agentbox-edge -j REJECT
rule iptables INPUT ! -i lo -p udp --dport 6901 -j DROP
rule iptables OUTPUT -d 169.254.169.254 -m owner --uid-owner agentbox-agent -j REJECT
if [ -e /proc/net/if_inet6 ]; then
  rule ip6tables INPUT ! -i lo -p udp --dport 6901 -j DROP
  rule ip6tables OUTPUT -d fd00:ec2::254 -m owner --uid-owner agentbox-agent -j REJECT
fi
echo "[firewall] $MODE ok"
