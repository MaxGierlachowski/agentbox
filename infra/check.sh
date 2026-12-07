#!/usr/bin/env bash
# Checks infra/ without any cloud account: formatting, validation of every root, and the plan test of
# a whole environment against mocked providers. Used by CI and by `bun run verify` (when tofu exists).
set -euo pipefail
cd "$(dirname "$0")"
TOFU=${TOFU:-tofu}

"$TOFU" fmt -recursive -check .
for root in bootstrap envs/staging envs/prod; do
  (cd "$root" && "$TOFU" init -backend=false -input=false >/dev/null && "$TOFU" validate)
done
(cd modules/stack && "$TOFU" init -input=false >/dev/null && "$TOFU" test)
