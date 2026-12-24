#!/usr/bin/env bash
# cli.sh PLAN... — install catalog CLIs (`cli.<name>` plan ids). Root, idempotent.
# gh/glab come with `agentbox up`; the rest is installed on demand from the config UI.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
arch="$(dpkg --print-architecture)"
apt_install() {
  local missing=() p
  for p in "$@"; do dpkg-query -W -f='${Status}' "$p" 2>/dev/null | grep -q 'install ok installed' || missing+=("$p"); done
  [ "${#missing[@]}" -eq 0 ] && return 0
  apt-get -o DPkg::Lock::Timeout=600 update -qq && apt-get -o DPkg::Lock::Timeout=600 install -y -qq --no-install-recommends "${missing[@]}" >/dev/null
}
install_uv() {
  local V=0.13.9 T tmp base
  case "$arch" in amd64) T=x86_64-unknown-linux-gnu ;; arm64) T=aarch64-unknown-linux-gnu ;; esac
  /usr/local/bin/uv --version 2>/dev/null | grep -q " $V" && return 0
  tmp="$(mktemp -d)"
  base="https://github.com/astral-sh/uv/releases/download/$V/uv-$T.tar.gz"
  curl -fsSL --retry 3 -o "$tmp/uv.tgz" "$base"
  curl -fsSL --retry 3 -o "$tmp/uv.sha" "$base.sha256"
  echo "$(cut -d' ' -f1 "$tmp/uv.sha")  $tmp/uv.tgz" | sha256sum -c --quiet -
  install -d /opt/agentbox/vendor/uv/$V
  tar -xzf "$tmp/uv.tgz" -C /opt/agentbox/vendor/uv/$V --strip-components=1
  ln -sfn /opt/agentbox/vendor/uv/$V/uv /usr/local/bin/uv
  ln -sfn /opt/agentbox/vendor/uv/$V/uvx /usr/local/bin/uvx
  rm -rf "$tmp"
}

# All packages in one go: one `apt-get update`, one install.
packages=()
for plan in "$@"; do
  case "$plan" in
    cli.git) packages+=(git) ;;
    cli.jq) packages+=(jq) ;;
    cli.ripgrep) packages+=(ripgrep) ;;
    cli.psql) packages+=(postgresql-client) ;;
    cli.docker) packages+=(docker.io docker-compose-v2) ;;
    cli.uv) ;;
    cli.gh|cli.glab) echo "$plan is installed by agentbox up" ;;
    *) echo "$plan cannot be installed automatically" >&2; exit 2 ;;
  esac
done
[ "${#packages[@]}" -eq 0 ] || apt_install "${packages[@]}"
for plan in "$@"; do
  case "$plan" in
    # Root equivalent. The catalog says so where the owner picks Docker.
    cli.docker) usermod -aG docker agentbox ;;
    cli.uv) install_uv ;;
  esac
  echo "[cli] $plan ok"
done
