#!/bin/sh
# agentbox installer: downloads the agentbox binary for this machine, verifies it and installs it.
#
#   curl -fsSL <release>/install.sh | sudo AGENTBOX_UP=1 sh      install and run `agentbox up`
#   curl -fsSL <release>/install.sh | sudo sh                    install only
#
# Env: AGENTBOX_VERSION (pinned below), AGENTBOX_UP=1, AGENTBOX_LISTEN=lan|local,
#      AGENTBOX_BASE_URL (where releases live; swap in your own mirror or domain).
#      AGENTBOX_TEST_RELEASE_KEY: another public key, only with a file:// base URL (local test releases).
#
# SHA256SUMS is trusted only with a valid minisign signature from the release key below (ADR 0020);
# `minisign -Vm SHA256SUMS -P <key>` checks the same signature by hand.
set -eu

AGENTBOX_VERSION="${AGENTBOX_VERSION:-0.0.0-dev}"
AGENTBOX_BASE_URL="${AGENTBOX_BASE_URL:-https://github.com/MaxGierlachowski/agentbox/releases/download}"
# Minisign public key of the release workflow (`bun scripts/release-key.ts`); the same key is in
# apps/agentbox/src/release.ts. Empty until the first signed release.
RELEASE_KEY=""

say() { printf '%s\n' "$*"; }
die() { printf 'agentbox install: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "run as root, e.g. curl -fsSL … | sudo sh"

if [ -r /etc/os-release ]; then
  # shellcheck disable=SC1091
  . /etc/os-release
fi
[ "${ID:-}" = "ubuntu" ] && [ "${VERSION_ID:-}" = "24.04" ] || die "agentbox supports Ubuntu 24.04 (found ${PRETTY_NAME:-unknown})"

case "$(uname -m)" in
  x86_64 | amd64) ARCH=x64 ;;
  aarch64 | arm64) ARCH=arm64 ;;
  *) die "unsupported CPU $(uname -m) (x86_64 and arm64 are supported)" ;;
esac

command -v curl >/dev/null 2>&1 || die "curl is required"
command -v sha256sum >/dev/null 2>&1 || die "sha256sum is required"

case "$AGENTBOX_BASE_URL" in
  file://*) RELEASE_KEY="${AGENTBOX_TEST_RELEASE_KEY:-$RELEASE_KEY}" ;;
  *) [ -z "${AGENTBOX_TEST_RELEASE_KEY:-}" ] || die "AGENTBOX_TEST_RELEASE_KEY only works with a file:// AGENTBOX_BASE_URL" ;;
esac
if [ -n "$RELEASE_KEY" ] && ! command -v openssl >/dev/null 2>&1; then
  say "  installing openssl (signature check)"
  { apt-get -qq update && apt-get -qq install -y --no-install-recommends openssl; } >/dev/null 2>&1 \
    || die "openssl is required to check the release signature"
fi

# ed25519_verify <message file> <raw signature file> <DER public key file>
ed25519_verify() {
  openssl pkeyutl -verify -pubin -keyform DER -inkey "$3" -rawin -in "$1" -sigfile "$2" >/dev/null 2>&1
}

# minisign_verify <file> <minisig> <public key> <version>: the prehashed Ed25519 signature
# (minisign "ED": over BLAKE2b-512 of the file), then the signed trusted comment, which must end in
# "version:<version>" so an older signed release cannot stand in for this one.
minisign_verify() {
  d="$tmp/minisign"
  mkdir -p "$d"
  printf '%s' "$3" | base64 -d >"$d/pk" 2>/dev/null || return 1
  sed -n 2p "$2" | base64 -d >"$d/sig" 2>/dev/null || return 1
  sed -n 4p "$2" | base64 -d >"$d/global.sig" 2>/dev/null || return 1
  [ "$(wc -c <"$d/pk")" -eq 42 ] && [ "$(wc -c <"$d/sig")" -eq 74 ] || return 1
  [ "$(head -c 2 "$d/pk")" = Ed ] && [ "$(head -c 2 "$d/sig")" = ED ] || return 1
  # Same key id.
  [ "$(head -c 10 "$d/pk" | tail -c 8 | od -An -tx1)" = "$(head -c 10 "$d/sig" | tail -c 8 | od -An -tx1)" ] || return 1
  # SubjectPublicKeyInfo DER prefix for a raw Ed25519 key.
  { printf '\060\052\060\005\006\003\053\145\160\003\041\000'; tail -c 32 "$d/pk"; } >"$d/pk.der"
  tail -c 64 "$d/sig" >"$d/sig.raw"
  openssl dgst -blake2b512 -binary "$1" >"$d/hash" || return 1
  ed25519_verify "$d/hash" "$d/sig.raw" "$d/pk.der" || return 1
  comment="$(sed -n 3p "$2")"
  case "$comment" in "trusted comment: "*) comment="${comment#trusted comment: }" ;; *) return 1 ;; esac
  { cat "$d/sig.raw"; printf '%s' "$comment"; } >"$d/global"
  ed25519_verify "$d/global" "$d/global.sig" "$d/pk.der" || return 1
  case "$comment" in *"version:$4") return 0 ;; *) return 1 ;; esac
}

TAG="v${AGENTBOX_VERSION}"
BIN="agentbox-linux-${ARCH}"
URL="${AGENTBOX_BASE_URL}/${TAG}"
DEST="/opt/agentbox/releases/${AGENTBOX_VERSION}"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT INT TERM

say "agentbox ${AGENTBOX_VERSION} (linux-${ARCH})"
say "  downloading ${URL}/${BIN}"
curl -fsSL --retry 3 -o "$tmp/$BIN" "${URL}/${BIN}" || die "download failed: ${URL}/${BIN}"
curl -fsSL --retry 3 -o "$tmp/SHA256SUMS" "${URL}/SHA256SUMS" || die "download failed: ${URL}/SHA256SUMS"
if [ -n "$RELEASE_KEY" ]; then
  curl -fsSL --retry 3 -o "$tmp/SHA256SUMS.minisig" "${URL}/SHA256SUMS.minisig" \
    || die "download failed: ${URL}/SHA256SUMS.minisig (unsigned release?)"
  minisign_verify "$tmp/SHA256SUMS" "$tmp/SHA256SUMS.minisig" "$RELEASE_KEY" "$AGENTBOX_VERSION" \
    || die "bad signature on SHA256SUMS of ${TAG}: refusing to install"
  say "  signature ok"
else
  say "  warning: this installer carries no release key; checking the sha256 only"
fi
expected="$(awk -v f="$BIN" '$2 == f { print $1 }' "$tmp/SHA256SUMS")"
[ -n "$expected" ] || die "$BIN is not listed in SHA256SUMS"
actual="$(sha256sum "$tmp/$BIN" | cut -d' ' -f1)"
[ "$expected" = "$actual" ] || die "checksum mismatch for $BIN (expected $expected, got $actual)"
say "  sha256 ok"

install -d -m 0755 "$DEST"
install -m 0755 "$tmp/$BIN" "$DEST/agentbox"
ln -sfn "$DEST" /opt/agentbox/current
ln -sfn /opt/agentbox/current/agentbox /usr/local/bin/agentbox
say "  installed /usr/local/bin/agentbox"

if [ "${AGENTBOX_UP:-0}" = "1" ]; then
  say ""
  if [ -n "${AGENTBOX_LISTEN:-}" ]; then
    exec /usr/local/bin/agentbox up --listen "$AGENTBOX_LISTEN"
  fi
  exec /usr/local/bin/agentbox up
fi
say ""
say "Next: sudo agentbox up"
