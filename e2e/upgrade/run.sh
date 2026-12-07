#!/usr/bin/env bash
# Upgrade E2E: an existing box with the previous release and a large, foreign Hermes home is raised
# to the new release with `agentbox up`; nothing of the user's setup may change and Hermes UI must keep
# its data. Runs in a fresh systemd container (native arm64 on Apple silicon, x64 elsewhere).
#
#   e2e/upgrade/run.sh <release-dir>            release-dir holds v<new>/{agentbox-linux-<arch>,install.sh,SHA256SUMS[.minisig]}
# Env: OLD (default 0.1.0-rc.3, installed from its GitHub release), NEW (default: apps/agentbox version),
#      AGENTBOX_TEST_RELEASE_KEY (public key of a throwaway key that signed the new release, ADR 0020),
#      RUNS (cron/webhook sessions, default 150000), PAD_KB (default 2), KEEP=1 keeps the container.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REL="$(cd "${1:?release dir}" && pwd)"
OLD="${OLD:-0.1.0-rc.3}"
NEW="${NEW:-$(jq -r .version "$HERE/../../apps/agentbox/package.json")}"
C="${CONTAINER:-agentbox-upgrade-e2e}"
OUT="${OUT:-$(mktemp -d)}"
step() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
box() { docker exec "$C" bash -c "$*"; }

docker build -q -t agentbox-testvm "$HERE/../video" >/dev/null
docker rm -f "$C" >/dev/null 2>&1 || true
docker run -d --name "$C" --hostname agentbox --privileged --cgroupns=host \
  -v /sys/fs/cgroup:/sys/fs/cgroup:rw --tmpfs /run --tmpfs /run/lock -v "$REL:/rel:ro" agentbox-testvm >/dev/null
[ "${KEEP:-}" = 1 ] || trap 'docker rm -f "$C" >/dev/null 2>&1 || true' EXIT
until box 'systemctl is-system-running 2>/dev/null | grep -qE "running|degraded"'; do sleep 1; done
docker cp "$HERE/fixture-home.py" "$C:/tmp/fixture-home.py"
docker cp "$HERE/check.py" "$C:/tmp/check.py"
docker cp "$HERE/wait-state.py" "$C:/tmp/wait-state.py"

step "install the previous release ($OLD)"
box "curl -fsSL https://github.com/MaxGierlachowski/agentbox/releases/download/v$OLD/install.sh -o /tmp/install-old.sh \
  && AGENTBOX_UP=1 AGENTBOX_LISTEN=lan sh /tmp/install-old.sh" >"$OUT/old.log" 2>&1 \
  || box "agentbox up" >>"$OUT/old.log" 2>&1 # one retry: `up` resumes (e.g. after a network hiccup)
grep -q 'services healthy' "$OUT/old.log" || { tail -20 "$OUT/old.log"; exit 1; }
grep 'services healthy' "$OUT/old.log"

step "make the Hermes home large and foreign"
# Hermes creates state.db with its schema on its first start; wait for it.
box "python3 /tmp/wait-state.py"
box "systemctl stop agentbox-hermes-ui agentbox-hermes && sudo -u agentbox python3 /tmp/fixture-home.py \
  --home /home/agentbox/.hermes --ui-data /var/lib/agentbox/hermes-ui --runs ${RUNS:-150000} --pad-kb ${PAD_KB:-2} >/tmp/manifest.json \
  && systemctl start agentbox-hermes agentbox-hermes-ui && ls -la /home/agentbox/.hermes/state.db"
sleep 45 # Hermes normalises its cron files on start; Hermes UI loads its data

step "previous release with this home"
box 'S=$(grep PROXY_SECRET /etc/agentbox/env/hermes-ui.env | cut -d= -f2); curl -s -m 120 -H "X-Agentbox-User: e2e" -H "X-Agentbox-Proxy-Secret: $S" http://127.0.0.1:8787/hermes/api/sessions | head -c 200; echo'

step "snapshot, then upgrade to $NEW"
box "python3 /tmp/check.py snapshot /tmp/before.json"
box "AGENTBOX_BASE_URL=file:///rel AGENTBOX_TEST_RELEASE_KEY='${AGENTBOX_TEST_RELEASE_KEY:-}' AGENTBOX_UP=1 AGENTBOX_LISTEN=lan sh /rel/v$NEW/install.sh" >"$OUT/new.log" 2>&1 \
  || box "agentbox up" >>"$OUT/new.log" 2>&1
grep -E 'hermes-ui|Hermes UI|services healthy' "$OUT/new.log" | sed 's/^.*  ✔/  ✔/'
grep -q 'services healthy' "$OUT/new.log" || { tail -20 "$OUT/new.log"; exit 1; }

step "check"
sleep 10
box "python3 /tmp/check.py /tmp/manifest.json /tmp/before.json"

step "second run is a noop"
box "agentbox up" >"$OUT/again.log" 2>&1
if grep -qE '  done' "$OUT/again.log"; then grep '  done' "$OUT/again.log"; echo "second run changed something"; exit 1; fi
echo "  ✔ noop"
printf '\n\033[32mUPGRADE E2E PASSED\033[0m (%s → %s, logs in %s)\n' "$OLD" "$NEW" "$OUT"
