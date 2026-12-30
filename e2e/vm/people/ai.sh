#!/bin/bash
# An AI service that does what it is told (see ai.ts), as Ace's model.
set -e
cd "$(dirname "$0")"
systemctl is-active -q people-ai || systemd-run -q --unit people-ai -E PORT=9988 -E BUN_BE_BUN=1 /usr/local/bin/agentbox "$PWD/ai.ts"
for pair in "provider custom" "base_url http://127.0.0.1:9988/box/v1" "default fake"; do
  runuser -u agentbox -- env HOME=/home/agentbox bash -lc "hermes config set model.${pair}"
done
systemctl restart agentbox-hermes
