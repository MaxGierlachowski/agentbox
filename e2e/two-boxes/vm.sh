#!/bin/sh
# Makes a clean Ubuntu 24.04 VM one of the two boxes. As root, the steps are in README.md.
#
#   sh vm.sh build <branch of agentbox> <branch of agentbox-ui>   build both and offer them to the other VM
#   sh vm.sh box dev|cfo [<address of the VM that built>]         install a box and bring in its people
set -eu
export HOME=/root DEBIAN_FRONTEND=noninteractive
HERE=/root/two-boxes
BUN=1.4.2
NODE=24.22.3
GITHUB=https://github.com/MaxGierlachowski
export PATH="$HERE/node/bin:$HERE/bun:$PATH"
mkdir -p "$HERE" && cd "$HERE"

programs() {
  apt-get update -q && apt-get install -qy git unzip xz-utils curl
  curl -fsSL "https://github.com/oven-sh/bun/releases/download/bun-v$BUN/bun-linux-x64.zip" -o bun.zip
  unzip -qo bun.zip && mv bun-linux-x64 bun
  mkdir -p node && curl -fsSL "https://nodejs.org/dist/v$NODE/node-v$NODE-linux-x64.tar.xz" | tar -xJ -C node --strip-components 1
}

case "$1" in
  build)
    programs
    # Building takes more memory than a box.
    [ -e /swap ] || { fallocate -l 4G /swap && chmod 600 /swap && mkswap /swap && swapon /swap; }
    git clone -q --depth 1 -b "$2" "$GITHUB/agentbox"
    git clone -q --depth 1 -b "$3" "$GITHUB/agentbox-ui"
    (cd agentbox-ui && npm ci && npm --prefix app ci)
    (cd agentbox && bun install && bun e2e/two-boxes/stand.ts build)
    cp -r agentbox/e2e/two-boxes/.out offer
    tar -cf offer/stand.tar --exclude .out -C agentbox e2e/two-boxes apps/agentbox/package.json apps/agentbox/src/host/artifacts.json
    systemd-run --unit two-boxes-offer python3 -m http.server -d "$HERE/offer" 8000
    ;;
  box)
    from="http://${3:-localhost}:8000"
    [ -n "${3:-}" ] && programs && mkdir -p agentbox && curl -fsS "$from/stand.tar" | tar -x -C agentbox
    mkdir -p /rel /etc/agentbox && curl -fsS "$from/rel.tar" | tar -x -C /rel
    grep -qs boxes /etc/agentbox/config.toml || printf '[features]\nboxes = true\n' >> /etc/agentbox/config.toml
    AGENTBOX_BASE_URL=file:///rel AGENTBOX_ARTIFACTS=/rel/artifacts.json AGENTBOX_UP=1 AGENTBOX_LISTEN=lan sh /rel/v*/install.sh
    systemd-run --unit two-boxes-ai "$HERE/bun/bun" "$HERE/agentbox/e2e/two-boxes/ai.ts"
    for setting in "provider custom" "base_url http://127.0.0.1:9988/$2/v1" "default fake"; do
      # shellcheck disable=SC2086
      runuser -u agentbox -- env HOME=/home/agentbox hermes config set model.$setting
    done
    systemctl restart agentbox-hermes
    ID=$(echo "$2" | tr a-z A-Z)
    env "TWO_BOXES_$ID=https://localhost:8443" bun agentbox/e2e/two-boxes/stand.ts fill "$2"
    ;;
esac
