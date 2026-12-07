# 0020 – Signed releases (minisign)

- Status: accepted
- Date: 2026-12-07

## Context

Releases were only checksum-verified: `install.sh` downloads `SHA256SUMS` from the same place as the
binary, so anyone who can change a release (a stolen GitHub token, a compromised mirror) can change
both (#5). Self-update (#16) and hosted boxes make this worse: a box would install whatever the
release location serves. Ubuntu 24.04 has no minisign or signify by default, and CI should not need
an extra tool either.

## Decision

- **Format: minisign** (Ed25519). The release workflow signs `SHA256SUMS`, which lists every release
  file (binaries, companion tarballs, `install.sh`), and publishes `SHA256SUMS.minisig`. Signatures
  are the prehashed kind (`ED`, Ed25519 over BLAKE2b-512), the default of current minisign, so
  `minisign -Vm SHA256SUMS -P <key>` checks a release by hand.
- **No tool in CI or on the box.** `apps/agentbox/src/minisign.ts` makes keys, signs and verifies
  with `node:crypto` (Ed25519, BLAKE2b). The secret key is the unencrypted minisign format
  (`minisign -G -W` produces the same), so the owner can also sign with the minisign tool.
- **The trusted comment names the version** (`timestamp:…<TAB>file:SHA256SUMS<TAB>version:<v>`).
  Verifiers require it to end in `version:<the version asked for>`, so a signed `SHA256SUMS` of an
  older release cannot be served in place of a newer one.
- **`install.sh` verifies with openssl** (Ubuntu 24.04 ships OpenSSL 3, which does Ed25519 and
  BLAKE2b-512): decode the key and signature, build an Ed25519 public key from a fixed DER prefix,
  `openssl pkeyutl -verify -rawin` on the BLAKE2b-512 hash, then on signature plus trusted comment.
  Only then is `SHA256SUMS` used to check the binary. If openssl is missing, it is installed with apt
  (signed by Ubuntu). `agentbox update` verifies the same way in TypeScript.
- **One public key, in two places:** `RELEASE_KEY` in `scripts/install.sh` and in
  `apps/agentbox/src/release.ts` (a unit test keeps them equal). `bun scripts/release-key.ts` makes a
  pair: the secret key goes to a file outside the repository (never printed), `--write` puts the
  public key into both files. The secret key lives only in the GitHub Actions secret
  `MINISIGN_SECRET_KEY` and the owner's password manager.
- **Tag builds fail closed:** `scripts/release.ts --require-signature` (used for `v*` tags) stops
  before building when the secret is missing or does not belong to `RELEASE_KEY`.
- **Tests sign with a throwaway key.** The e2e workflows generate a key in the job and hand its
  public key to `install.sh` and `agentbox update` as `AGENTBOX_TEST_RELEASE_KEY`, which both honour
  only together with a `file://` `AGENTBOX_BASE_URL`: a production install cannot be pointed at
  another key.

## Consequences

- Until the owner generates the key, `RELEASE_KEY` is empty: `install.sh` then warns and checks the
  sha256 only (as before), `agentbox update` refuses, and tag builds fail. The first signed release
  must bump the version in the same commit that sets the key, because the installer on Pages
  downloads the release of the version it was built with.
- Releases made before the key cannot be installed with a script that has the key (no `.minisig`);
  their own `install.sh` still installs them.
- Rotating the key: publish a release signed with the old key whose installer and binary carry the
  new key, then switch the secret. A lost secret key means a new key and a manual reinstall for boxes
  that self-update.
