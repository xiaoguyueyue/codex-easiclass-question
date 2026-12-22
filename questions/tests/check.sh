#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
C=/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex
run(){ printf '\n$ '; printf '%s ' "$@"; echo; "$@" || { r=$?; echo "exit=$r"; exit "$r"; }; echo "exit=0"; }
run npm run build
run npm run typecheck
run node tests/session.mjs
run node tests/conversation.mjs
run npm test
run npm run test:ui
run python3 tests/restart.py
run python3 tests/probe.py
run python3 tests/upgrade.py
run "$C" plugin list -m codex-easiclass-question --json
run diff -qr ../plugins/questions "$HOME/.codex/plugins/cache/codex-easiclass-question/codex-easiclass-question/1.4.5"
run python3 tests/installed.py
run node tests/frame-live.mjs
run shasum -a 256 ../plugins/questions/{server.mjs,inbox.html,.mcp.json,.codex-plugin/plugin.json}
