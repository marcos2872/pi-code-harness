#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
AGENT="$(mktemp -d)"
trap 'rm -rf "$AGENT"' EXIT

cd "$ROOT"
node --test tests/*.test.ts

pi --agent-dir "$AGENT" -e "$ROOT/src/index.ts" --help >"$AGENT/help.out" 2>"$AGENT/help.err"
grep -q -- "--claude-plan-auto-approve" "$AGENT/help.out"
if grep -Eiq "failed to load extension|error loading extension" "$AGENT/help.err"; then
  cat "$AGENT/help.err" >&2
  exit 1
fi
echo "smoke ok: unit tests pass and harness extension loads in an isolated agent dir"
