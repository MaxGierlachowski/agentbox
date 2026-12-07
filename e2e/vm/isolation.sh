#!/usr/bin/env bash
# Agent isolation on an installed box (ADR 0019), run as root: the agent user cannot read agentbox's
# config, database, secret store or CLI token, cannot reach the cloud metadata service, and reaches
# `agentbox api` only with its scoped token. Used by .github/workflows/e2e-install.yml and
# e2e/vm/acceptance.sh (`ssh box sudo bash -s < e2e/vm/isolation.sh`).
set -euo pipefail
A=agentbox-agent
as() { sudo -n -u "$A" -- "$@"; }
ok() { echo "  ✔ $*"; }
fail() {
  echo "  ✖ $*" >&2
  exit 1
}

# 1. Every service runs as the user it should.
for u in hermes hermes-ui paseo chrome kasmvnc; do
  [ "$(systemctl show -p User --value "agentbox-$u")" = "$A" ] || fail "agentbox-$u does not run as $A"
  pid=$(systemctl show -p MainPID --value "agentbox-$u")
  [ "$(ps -o uid= -p "$pid" | tr -d ' ')" = "$(id -u "$A")" ] || fail "agentbox-$u (pid $pid) is not $A"
done
[ "$(systemctl show -p User --value agentbox-config)" = agentbox ] || fail "agentbox-config user"
id -nG "$A" | tr ' ' '\n' | grep -qx agentbox && fail "$A is in the agentbox group"
ok "agents run as $A; the config server as agentbox"

# 2. Nothing of agentbox's is readable to the agent user: config, env files, TLS key (LAN boxes), cloud
#    claim stash and callback token (hosted boxes), DB, age identity and secret store, CLI token.
files=$(find /etc/agentbox /var/lib/agentbox/state /var/lib/agentbox/secrets /run/agentbox -type f)
for f in /var/lib/agentbox/state/agentbox.db /run/agentbox/cli.token; do
  grep -qx "$f" <<<"$files" || fail "$f missing"
done
[ -n "$(find /var/lib/agentbox/secrets -name 'identity*' -type f)" ] || fail "age identity missing"
n=0
for f in $files; do
  as cat "$f" >/dev/null 2>&1 && fail "$A can read $f"
  n=$((n + 1))
done
for d in /etc/agentbox /var/lib/agentbox/state /var/lib/agentbox/secrets /var/lib/agentbox/caddy /run/agentbox; do
  as ls "$d" >/dev/null 2>&1 && fail "$A can list $d"
done
ok "$A can read none of $n protected files (config, env, TLS key, DB, age store, CLI token)"
as test -w /home/agentbox/work -a -w /home/agentbox/.hermes -a -w /var/lib/agentbox/chrome-profile \
  || fail "$A cannot write its own home"
ok "$A owns its home, Hermes home, repos and browser profile"

# 3. Cloud metadata is rejected for the agent uid only (curl exit 7: connection refused).
iptables -w -C OUTPUT -d 169.254.169.254 -m owner --uid-owner "$A" -j REJECT || fail "no metadata rule"
rc=0
as curl -s -m 5 -o /dev/null http://169.254.169.254/ || rc=$?
[ "$rc" = 7 ] || fail "metadata from $A: curl exit $rc, want 7 (refused)"
ok "169.254.169.254 refused for $A (root: HTTP $(curl -s -m 5 -o /dev/null -w '%{http_code}' -H Metadata:true http://169.254.169.254/ || true))"

# 4. `agentbox api` as the agent: the scoped token works for agent procedures, not for owner ones.
as agentbox api system.info >/dev/null || fail "agentbox api system.info as $A"
[ "$(as agentbox api auth.me | jq -r .via)" = agent ] || fail "agent token is not scoped (via != agent)"
out=$(as agentbox api devices.list 2>&1) && fail "devices.list allowed for $A"
grep -q "Not available to agents" <<<"$out" || fail "devices.list: $out"
# The config server still reaches the agent's home (through sudo as the agent user).
agentbox api soul.get >/dev/null || fail "soul.get as root"
agentbox api profiles.list >/dev/null || fail "profiles.list as root"
ok "agentbox api: scoped agent token; owner procedures refused; the server reads the agent home"
