#!/usr/bin/env bash
# firewall.sh — runtime rules (agentbox-firewall.service, every boot). Idempotent, fails closed.
# - Only the iroh gateway (uid agentbox-edge) may connect to Caddy's iroh ingress :8081: that
#   listener trusts X-Iroh-Remote-Id. It binds 127.0.0.1 only, so the rule is IPv4 (::1 can't reach it).
# - KasmVNC's UDP transport must not face the network.
# Rules are inserted at the top of the chain (-I) so earlier ACCEPTs (ufw's loopback rules) can't
# pre-empt them; -C keeps reruns from duplicating them. Any failure exits non-zero.
set -euo pipefail

ensure() { # ensure <iptables|ip6tables> <chain> <rule...>
  local ipt=$1
  shift
  command -v "$ipt" >/dev/null || {
    echo "[firewall] $ipt not found: refusing to run without the agentbox rules" >&2
    exit 1
  }
  "$ipt" -w -C "$@" 2>/dev/null || "$ipt" -w -I "$@"
}

ensure iptables OUTPUT -o lo -p tcp --dport 8081 -m owner ! --uid-owner agentbox-edge -j REJECT
ensure iptables INPUT ! -i lo -p udp --dport 6901 -j DROP
if [ -e /proc/net/if_inet6 ]; then
  ensure ip6tables INPUT ! -i lo -p udp --dport 6901 -j DROP
fi
echo "[firewall] ok"
