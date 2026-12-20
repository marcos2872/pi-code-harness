#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
AGENT="$(mktemp -d)"
trap 'rm -rf "$AGENT"' EXIT

cd "$ROOT"
if [ ! -d "$ROOT/node_modules" ]; then
  echo "smoke: dependências ausentes; rode 'npm install --omit=dev' ou 'make deps'." >&2
  exit 1
fi
node --test tests/*.test.ts pi/lib/*.test.ts pi/subagents/*.test.ts

pi --agent-dir "$AGENT" -e "$ROOT" --help >"$AGENT/help.out" 2>"$AGENT/help.err"
grep -q -- "--pi-code-plan-auto-approve" "$AGENT/help.out"
if grep -Eiq "failed to load extension|error loading extension" "$AGENT/help.err"; then
  cat "$AGENT/help.err" >&2
  exit 1
fi
echo "smoke ok: unit tests pass and full package (harness + vendorized extensions) loads in an isolated agent dir"
