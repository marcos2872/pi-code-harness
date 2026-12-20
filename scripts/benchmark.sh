#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
AGENT="$(mktemp -d)"
WORK="$(mktemp -d)"
trap 'rm -rf "$AGENT" "$WORK"' EXIT

# Isolated agent dir: only auth/catalog + default model, no global packages.
cp "$HOME/.pi/agent/auth.json" "$AGENT/auth.json"
if [ -f "$HOME/.pi/agent/models-store.json" ]; then cp "$HOME/.pi/agent/models-store.json" "$AGENT/models-store.json"; fi
cat >"$AGENT/settings.json" <<'EOF'
{
  "defaultProvider": "opencode-go",
  "defaultModel": "deepseek-v4.1-flash"
}
EOF

make_fixture_a() {
  local dir="$1"
  mkdir -p "$dir"
  cat >"$dir/package.json" <<'EOF'
{"name":"fixture-a","private":true,"scripts":{"test":"node --test"}}
EOF
  cat >"$dir/calc.js" <<'EOF'
function add(a, b) {
  return a - b;
}
module.exports = { add };
EOF
  cat >"$dir/calc.test.js" <<'EOF'
const test = require("node:test");
const assert = require("node:assert");
const { add } = require("./calc");
test("adds", () => assert.equal(add(2, 3), 5));
EOF
  git -C "$dir" init -q
  git -C "$dir" add .
  git -C "$dir" -c user.email=bench@example.com -c user.name=bench commit -qm init
}

make_fixture_b() {
  local dir="$1"
  mkdir -p "$dir"
  cat >"$dir/package.json" <<'EOF'
{"name":"fixture-b","private":true,"scripts":{"test":"node --test"}}
EOF
  cat >"$dir/slug.js" <<'EOF'
function slugify(input) {
  return input;
}
module.exports = { slugify };
EOF
  git -C "$dir" init -q
  git -C "$dir" add .
  git -C "$dir" -c user.email=bench@example.com -c user.name=bench commit -qm init
}

make_fixture_c() {
  local dir="$1"
  mkdir -p "$dir/lib"
  cat >"$dir/package.json" <<'EOF'
{"name":"fixture-c","private":true,"scripts":{"test":"node --test"}}
EOF
  cat >"$dir/lib/config.js" <<'EOF'
function parsePort(value) {
  return Number(value);
}
function validateConfig(config) {
  return { port: parsePort(config.port) };
}
module.exports = { parsePort, validateConfig };
EOF
  cat >"$dir/lib/config.test.js" <<'EOF'
const test = require("node:test");
const assert = require("node:assert");
const { validateConfig } = require("./config");
test("accepts valid port", () => assert.deepEqual(validateConfig({ port: "8080" }), { port: 8080 }));
test("rejects invalid port", () => assert.throws(() => validateConfig({ port: "abc" })));
EOF
  git -C "$dir" init -q
  git -C "$dir" add .
  git -C "$dir" -c user.email=bench@example.com -c user.name=bench commit -qm init
}

PROMPT_A="Fix the failing bug in this repository so that npm test passes. Read the files first, then run npm test to verify."
PROMPT_B="Implement slugify in slug.js: lowercase, trim, replace whitespace with hyphens, remove characters other than a-z0-9-, and collapse repeated hyphens. Add tests covering normal text and edge cases, then run npm test."
PROMPT_C="Inspect the repository and fix parsePort/validateConfig so port values must be integers between 1 and 65535 (empty, non-numeric and out-of-range values throw a clear Error). Add tests and run npm test."

OUT="$WORK/results.md"
{
  echo "# Benchmark harness Pi vs Claude Code-style"
  echo
  echo "- Data: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "- Modelo: opencode-go/deepseek-v4.1-flash"
  echo "- Agent dir isolado, sem pacotes globais; harness = \`pi -e $ROOT\` (pacote completo: harness + extensões vendorizadas)"
  echo
  echo "| Tarefa | Config | Testes depois | Exit | Tempo (s) | Diff |"
  echo "|---|---|---|---:|---:|---|"
} >"$OUT"

run_case() {
  local id="$1" prompt="$2" fixture="$3" harness="$4"
  local dir
  dir="$(mktemp -d -p "$WORK")"
  "$fixture" "$dir"
  local start end elapsed exit_code test_code status diff
  start=$(date +%s)
  set +e
  (
    cd "$dir" && timeout 300 pi --agent-dir "$AGENT" --no-session \
      ${harness:+-e "$ROOT"} \
      -p "$prompt" >"$dir/pi.log" 2>&1
  )
  exit_code=$?
  set -e
  end=$(date +%s)
  elapsed=$((end - start))
  set +e
  (cd "$dir" && npm test >"$dir/test.log" 2>&1)
  test_code=$?
  set -e
  if [ "$test_code" -eq 0 ]; then status="pass"; else status="fail"; fi
  diff=$(git -C "$dir" diff --stat | tail -1 || true)
  [ -z "$diff" ] && diff="(sem diff)"
  echo "| $id | $([ "$harness" = 1 ] && echo harness || echo baseline) | $status | $exit_code | $elapsed | $diff |" >>"$OUT"
  echo "run $id $([ "$harness" = 1 ] && echo harness || echo baseline): pi_exit=$exit_code tests=$status" >&2
  if [ -n "${BENCH_KEEP:-}" ]; then cp -a "$dir" "$BENCH_KEEP/$(basename "$dir")-$id-$harness"; fi
  rm -rf "$dir"
}

run_case "A-bug" "$PROMPT_A" make_fixture_a 0
run_case "A-bug" "$PROMPT_A" make_fixture_a 1
run_case "B-slugify" "$PROMPT_B" make_fixture_b 0
run_case "B-slugify" "$PROMPT_B" make_fixture_b 1
run_case "C-validate" "$PROMPT_C" make_fixture_c 0
run_case "C-validate" "$PROMPT_C" make_fixture_c 1

mkdir -p "$ROOT/docs"
cp "$OUT" "$ROOT/docs/benchmark.md"
cat "$OUT"
