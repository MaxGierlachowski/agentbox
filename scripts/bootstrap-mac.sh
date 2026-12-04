#!/usr/bin/env bash
# The agent stack on a Mac, for one user, in a few minutes: Paseo with the paseo-mcp plugin, Hermes with
# its gateway, hermes-paseo-bridge in every Hermes profile, and Hermes UI as a LaunchAgent.
#
#   scripts/bootstrap-mac.sh            install what is missing, leave the rest alone
#   scripts/bootstrap-mac.sh --check    only report; changes nothing (exit 1 if something is missing)
#   --yes                               install missing tools without asking
#   --upgrade                           also move paseo-mcp and the bridge to the pinned versions
#   --no-ui                             skip Hermes UI
#
# Idempotent: every step checks first and says "ok" when there is nothing to do. On a Mac that already
# runs the stack, a run changes nothing. No sudo; nothing outside your home and the user's LaunchAgents.
# Pins (override with the environment): PASEO_VERSION, PASEO_MCP_REF, HERMES_REF, BRIDGE_REF, HERMES_UI_REF,
# HERMES_UI_DIR (where a new Hermes UI checkout goes).
set -euo pipefail

PASEO_VERSION=${PASEO_VERSION:-0.17.4}
PASEO_MCP_REPO=${PASEO_MCP_REPO:-MaxGierlachowski/paseo-mcp}
PASEO_MCP_REF=${PASEO_MCP_REF:-v0.8.0}
BRIDGE_REPO=${BRIDGE_REPO:-MaxGierlachowski/hermes-paseo-bridge}
BRIDGE_REF=${BRIDGE_REF:-v0.3.3}
HERMES_UI_REPO=${HERMES_UI_REPO:-MaxGierlachowski/hermes-ui}
HERMES_UI_REF=${HERMES_UI_REF:-v0.4.0}
HERMES_UI_DIR=${HERMES_UI_DIR:-$HOME/hermes-ui}
HERMES_REF=${HERMES_REF:-v0.23.4}
HERMES_INSTALLER=${HERMES_INSTALLER:-https://hermes-agent.nousresearch.com/install.sh}
HERMES_HOME=${HERMES_HOME:-$HOME/.hermes}
PASEO_HOME=${PASEO_HOME:-$HOME/.paseo}
DISCOVERY="$PASEO_HOME/paseo-mcp.local.json"

CHECK=0 YES=0 UPGRADE=0 UI=1
for a in "$@"; do
  case "$a" in
    --check) CHECK=1 ;;
    --yes | -y) YES=1 ;;
    --upgrade) UPGRADE=1 ;;
    --no-ui) UI=0 ;;
    -h | --help) sed -n '2,15p' "$0"; exit 0 ;;
    *) echo "unknown option: $a" >&2; exit 2 ;;
  esac
done

MISSING=0
step() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
ok() { printf '   \033[32m✓\033[0m %s\n' "$*"; }
todo() { printf '   \033[33m•\033[0m %s\n' "$*"; MISSING=$((MISSING + 1)); }
warn() { printf '   \033[33m!\033[0m %s\n' "$*" >&2; }
die() { printf '   \033[31m✗\033[0m %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }
# act <description> <command...>: run it unless --check; in --check mode count it as missing.
act() {
  local what=$1; shift
  if [[ $CHECK == 1 ]]; then todo "would: $what"; return 0; fi
  printf '   → %s\n' "$what"
  "$@"
}
ask() { [[ $YES == 1 ]] && return 0; [[ -t 0 ]] || return 1; read -r -p "   $1 [y/N] " r; [[ $r == [yY]* ]]; }
# tag_commit <owner/repo> <tag>: the commit a tag points at (annotated tags peeled), or "".
tag_commit() {
  local out
  out=$(git ls-remote "https://github.com/$1.git" "refs/tags/$2" "refs/tags/$2^{}" 2>/dev/null || true)
  { grep '\^{}$' <<<"$out" || head -n1 <<<"$out"; } | head -n1 | cut -f1
}

[[ $(uname -s) == Darwin ]] || die "this script is for macOS (Linux VMs: scripts/install.sh)"

# ---------------------------------------------------------------- tools
step "Tools"
for t in git curl node npm; do
  if have "$t"; then ok "$t $("$t" --version 2>/dev/null | head -n1)"; else todo "$t is missing (Homebrew: brew install ${t/npm/node})"; fi
done
if have node; then
  major=$(node -p 'process.versions.node.split(".")[0]')
  ((major >= 22)) || todo "Node $major is too old: 22 or newer (Hermes UI wants 24)"
fi

# ---------------------------------------------------------------- Paseo
step "Paseo $PASEO_VERSION"
PASEO=""
if have paseo; then PASEO=$(command -v paseo)
elif [[ -x /Applications/Paseo.app/Contents/Resources/bin/paseo ]]; then PASEO=/Applications/Paseo.app/Contents/Resources/bin/paseo
fi
if [[ -z $PASEO ]]; then
  if [[ $CHECK == 1 ]] || ask "install the Paseo CLI @getpaseo/cli@$PASEO_VERSION with npm (or install the Paseo app)?"; then
    act "npm install -g @getpaseo/cli@$PASEO_VERSION" npm install -g "@getpaseo/cli@$PASEO_VERSION"
    if have paseo; then PASEO=$(command -v paseo); fi
  else
    todo "Paseo is missing: install the app from https://paseo.sh, or npm install -g @getpaseo/cli@$PASEO_VERSION"
  fi
fi
if [[ -n $PASEO ]]; then
  ok "paseo $("$PASEO" --version 2>/dev/null | head -n1) ($PASEO)"
  daemon=$("$PASEO" daemon status 2>/dev/null || true)
  if grep -Eq '^pid: [0-9]+' <<<"$daemon"; then
    ok "daemon running ($(sed -n 's/^listen: //p' <<<"$daemon"))"
  else
    act "start the Paseo daemon" "$PASEO" daemon start
  fi

  # paseo-mcp plugin
  plugin=$("$PASEO" plugin ls paseo-mcp --json 2>/dev/null || true)
  if [[ $plugin == *'"status": "running"'* ]]; then
    rev=$(printf '%s' "$plugin" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const p=JSON.parse(s)[0];console.log(p.commit||p.installation?.currentRevision||"")}catch{console.log("")}})')
    want=$(tag_commit "$PASEO_MCP_REPO" "$PASEO_MCP_REF")
    if [[ -n $want && $rev != "$want" ]]; then
      if [[ $UPGRADE == 1 ]]; then act "update paseo-mcp to $PASEO_MCP_REF" "$PASEO" plugin update paseo-mcp --ref "$PASEO_MCP_REF"
      else ok "paseo-mcp running at ${rev:0:8} (pin $PASEO_MCP_REF is ${want:0:8}; --upgrade moves it)"; fi
    else
      ok "paseo-mcp running at ${rev:0:8}"
    fi
  else
    act "install paseo-mcp $PASEO_MCP_REF" "$PASEO" plugin install "https://github.com/$PASEO_MCP_REPO.git" --ref "$PASEO_MCP_REF"
  fi

  # local discovery (paseo-mcp 0.8+): URL and read token for local clients, no setup
  for _ in $(seq 1 20); do [[ -s $DISCOVERY ]] && break; [[ $CHECK == 1 ]] && break; sleep 1; done
  if [[ -s $DISCOVERY ]] && grep -q '"url": "http' "$DISCOVERY"; then
    ok "discovery file $DISCOVERY ($(stat -f '%Lp' "$DISCOVERY"))"
  else
    todo "no discovery file at $DISCOVERY yet (paseo-mcp 0.8+ writes it; --upgrade, or check 'paseo plugin logs paseo-mcp')"
  fi
fi

# ---------------------------------------------------------------- Hermes
step "Hermes"
HERMES=""
if have hermes; then HERMES=$(command -v hermes)
elif [[ -x $HOME/.local/bin/hermes ]]; then HERMES=$HOME/.local/bin/hermes
fi
if [[ -z $HERMES ]]; then
  if [[ $CHECK == 1 ]] || ask "install Hermes $HERMES_REF with its official installer ($HERMES_INSTALLER)?"; then
    act "install Hermes $HERMES_REF" bash -c "curl -fsSL '$HERMES_INSTALLER' | bash -s -- --branch '$HERMES_REF'"
    if have hermes; then HERMES=$(command -v hermes)
    elif [[ -x $HOME/.local/bin/hermes ]]; then HERMES=$HOME/.local/bin/hermes; fi
  else
    todo "Hermes is missing: curl -fsSL $HERMES_INSTALLER | bash -s -- --branch $HERMES_REF, then hermes setup"
  fi
fi
if [[ -n $HERMES ]]; then
  ok "$("$HERMES" --version 2>/dev/null | head -n1) ($HERMES)"
  gw=$("$HERMES" gateway status 2>/dev/null || true)
  if [[ $gw == *"Gateway is running"* ]]; then
    ok "gateway running (one gateway serves every profile)"
  else
    act "install and start the gateway as a LaunchAgent" bash -c "'$HERMES' gateway install && '$HERMES' gateway start"
  fi

  # hermes-paseo-bridge in every profile
  step "hermes-paseo-bridge in every profile ($BRIDGE_REF)"
  bridge_sha=$(tag_commit "$BRIDGE_REPO" "$BRIDGE_REF")
  want_version=${BRIDGE_REF#v}
  profiles=(default)
  if [[ -d $HERMES_HOME/profiles ]]; then
    for d in "$HERMES_HOME"/profiles/*/; do [[ -f $d/config.yaml ]] && profiles+=("$(basename "$d")"); done
  fi
  for p in "${profiles[@]}"; do
    line=$("$HERMES" -p "$p" plugins list --plain --no-bundled 2>/dev/null | awk '$NF == "hermes-paseo-bridge"' || true)
    state=$(awk '{print $1}' <<<"$line") version=$(awk '{print $(NF-1)}' <<<"$line")
    install=("$HERMES" -p "$p" plugins install "$BRIDGE_REPO")
    [[ -n $bridge_sha ]] && install+=(--ref "$bridge_sha")
    if [[ -z $line ]]; then
      act "[$p] install the bridge" "${install[@]}" --enable
    elif [[ $state != enabled ]]; then
      act "[$p] enable the bridge" "$HERMES" -p "$p" plugins enable hermes-paseo-bridge
    elif [[ $version != "$want_version" && $UPGRADE == 1 ]]; then
      act "[$p] update the bridge $version -> $want_version" "${install[@]}" --force --enable
    elif [[ $version != "$want_version" ]]; then
      ok "[$p] bridge $version enabled (pin $want_version; --upgrade moves it)"
    else
      ok "[$p] bridge $version enabled"
    fi
    # Hermes' permission for the plugin to start turns: one line per profile, granted here because you
    # run this script to set up the stack (README: why it is not part of the install).
    granted=$("$HERMES" -p "$p" config get plugins.entries.hermes-paseo-bridge.allow_gateway_injection 2>/dev/null || true)
    if [[ $granted == [Tt]rue ]]; then
      ok "[$p] allow_gateway_injection"
    else
      act "[$p] allow the bridge to start turns (allow_gateway_injection)" \
        "$HERMES" -p "$p" config set plugins.entries.hermes-paseo-bridge.allow_gateway_injection true
    fi
  done
fi

# ---------------------------------------------------------------- Hermes UI
if [[ $UI == 1 ]]; then
  step "Hermes UI"
  agent=$(grep -l 'hermes-ui.mjs' "$HOME"/Library/LaunchAgents/*.plist 2>/dev/null | head -n1 || true)
  ui_dir=""
  if [[ -n $agent ]]; then
    ui_dir=$(/usr/libexec/PlistBuddy -c 'Print :WorkingDirectory' "$agent" 2>/dev/null || true)
    ok "LaunchAgent $(basename "$agent" .plist) runs $ui_dir"
  elif [[ -f $HERMES_UI_DIR/bin/hermes-ui.mjs ]]; then
    ui_dir=$HERMES_UI_DIR
    ok "checkout at $ui_dir (no LaunchAgent yet)"
  else
    act "clone Hermes UI ($HERMES_UI_REF) to $HERMES_UI_DIR" \
      git clone --branch "$HERMES_UI_REF" "https://github.com/$HERMES_UI_REPO.git" "$HERMES_UI_DIR"
    ui_dir=$HERMES_UI_DIR
  fi
  if [[ -z $agent && -d $ui_dir ]]; then
    # The web app is Hermes UI's app (app/, its own npm project): its dependencies, then its web export.
    act "build Hermes UI" bash -c "cd '$ui_dir' && npm ci --no-audit --no-fund && npm --prefix app ci --no-audit --no-fund && npm run build"
    plist=$HOME/Library/LaunchAgents/io.github.hermes-ui.plist
    act "install the LaunchAgent io.github.hermes-ui" bash -c \
      "cd '$ui_dir' && node server/scripts/launchd-plist.mjs > '$plist' && launchctl bootstrap gui/$(id -u) '$plist'"
  fi

  # The Mails companion (a Hermes plugin that ships with Hermes UI), in the default profile
  if [[ -n $HERMES ]]; then
    companion=$("$HERMES" plugins list --plain --no-bundled 2>/dev/null | awk '$NF == "hermes-ui-mail" && $1 == "enabled"' || true)
    if [[ -n $companion ]]; then
      ok "hermes-ui-mail companion enabled"
    elif [[ -d $ui_dir/hermes-plugins/hermes-ui-mail ]]; then
      [[ -d $HERMES_HOME/plugins/hermes-ui-mail ]] ||
        act "copy the hermes-ui-mail companion" cp -R "$ui_dir/hermes-plugins/hermes-ui-mail" "$HERMES_HOME/plugins/hermes-ui-mail"
      act "enable the hermes-ui-mail companion" "$HERMES" plugins enable hermes-ui-mail
    fi
    allow=$("$HERMES" config get plugins.entries.hermes-ui-mail.mcp_allowlist 2>/dev/null | sed -n 's/^ *- //p' | paste -sd, - || true)
    if [[ -n $allow ]]; then
      ok "hermes-ui-mail may use: $allow"
    else
      # Deliberately not set here: which mailbox Hermes may read is your decision.
      warn "Mails: allow your mail MCP server yourself when you want it: hermes config set plugins.entries.hermes-ui-mail.mcp_allowlist '[<server>]'"
    fi
  fi
fi

# ---------------------------------------------------------------- summary
step "Summary"
if ((MISSING == 0)); then
  ok "everything is in place"
else
  todo "$MISSING thing(s) $([[ $CHECK == 1 ]] && echo "missing (run without --check to install)" || echo "still need you, see above")"
  [[ $CHECK == 1 ]] && exit 1
fi
