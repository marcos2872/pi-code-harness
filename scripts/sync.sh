#!/usr/bin/env bash
# Sincroniza o pi-code-harness com o Pi do usuário sem tocar em outros pacotes.
#
# Uso:
#   scripts/sync.sh copy   -> espelha o app em SYNC_DIR, instala deps e registra a cópia no Pi
#   scripts/sync.sh local  -> registra o próprio clone (dev) no Pi
#
# Variáveis:
#   PI_BIN    binário do Pi (default: $PI ou pi)
#   AGENT_DIR agent dir alvo (default: $HOME/.pi/agent)
#   SYNC_DIR  pasta da cópia de produção (default: ${XDG_DATA_HOME:-$HOME/.local/share}/pi-code-harness)
#   ROOT      raiz do repositório (default: inferida do script)
set -euo pipefail

MODE="${1:-copy}"
case "$MODE" in
  copy|local) ;;
  *)
    echo "uso: $0 copy|local" >&2
    exit 2
    ;;
esac

ROOT="${ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)}"
ROOT_ABS="$(cd "$ROOT" && pwd -P)"
PI_BIN="${PI_BIN:-${PI:-pi}}"
AGENT_DIR="${AGENT_DIR:-${PI_AGENT_DIR:-$HOME/.pi/agent}}"
SYNC_DIR="${SYNC_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/pi-code-harness}"

case "$SYNC_DIR" in
  /*) ;;
  *) SYNC_DIR="$PWD/$SYNC_DIR" ;;
esac
SYNC_DIR="${SYNC_DIR%/}"

die() {
  echo "sync: $*" >&2
  exit 1
}

command -v "$PI_BIN" >/dev/null 2>&1 || die "executável do Pi não encontrado: $PI_BIN"

if [ -z "$SYNC_DIR" ] || [ "$SYNC_DIR" = "/" ] || [ "$SYNC_DIR" = "$HOME" ]; then
  die "SYNC_DIR inválido: '$SYNC_DIR'"
fi
if [ "$SYNC_DIR" = "$ROOT_ABS" ]; then
  die "SYNC_DIR não pode ser igual à raiz do repositório"
fi
case "$SYNC_DIR/" in
  "$ROOT_ABS/"*) die "SYNC_DIR não pode ficar dentro do repositório: $SYNC_DIR" ;;
esac

mkdir -p "$AGENT_DIR"

remove_previous() {
  local source="$1" output status
  if [ ! -f "$AGENT_DIR/settings.json" ]; then
    return 0
  fi
  set +e
  output="$("$PI_BIN" --agent-dir "$AGENT_DIR" remove "$source" 2>&1)"
  status=$?
  set -e
  if [ "$status" -eq 0 ]; then
    echo "→ instalação anterior removida: $source"
    return 0
  fi
  if printf '%s' "$output" | grep -q "No matching package found"; then
    return 0
  fi
  printf '%s\n' "$output" >&2
  return "$status"
}

if [ "$MODE" = "copy" ]; then
  command -v rsync >/dev/null 2>&1 || die "rsync é necessário para o sync normal"
  command -v npm >/dev/null 2>&1 || die "npm é necessário para instalar as dependências da cópia"

  mkdir -p "$SYNC_DIR"
  SYNC_DIR="$(cd "$SYNC_DIR" && pwd -P)"
  if [ "$SYNC_DIR" = "$ROOT_ABS" ]; then
    die "SYNC_DIR resolveu para a raiz do repositório"
  fi
  case "$SYNC_DIR/" in
    "$ROOT_ABS/"*) die "SYNC_DIR não pode ficar dentro do repositório: $SYNC_DIR" ;;
  esac

  echo "→ espelhando o repositório em $SYNC_DIR"
  rsync -a --delete \
    --exclude '.git' \
    --exclude '.pi' \
    --exclude '.agents' \
    --exclude 'node_modules' \
    --exclude 'browser/node_modules' \
    --exclude 'browser/dist' \
    --exclude 'claude-code' \
    --exclude 'mcp.json' \
    "$ROOT_ABS/" "$SYNC_DIR/"

  echo "→ instalando dependências de runtime na cópia"
  (cd "$SYNC_DIR" && npm install --omit=dev --no-audit --no-fund)

  TARGET="$SYNC_DIR"
  remove_previous "$ROOT_ABS"
  remove_previous "$SYNC_DIR"
else
  [ -d "$ROOT_ABS/node_modules" ] || die "dependências ausentes no clone; rode 'make deps' primeiro"
  echo "→ usando o clone como pacote (modo desenvolvimento): $ROOT_ABS"
  TARGET="$ROOT_ABS"
  remove_previous "$SYNC_DIR"
  remove_previous "$ROOT_ABS"
fi

echo "→ registrando no Pi ($AGENT_DIR): $TARGET"
"$PI_BIN" --agent-dir "$AGENT_DIR" install "$TARGET"

if [ "$MODE" = "copy" ]; then
  echo "sync ok: cópia $SYNC_DIR instalada em $AGENT_DIR (outros pacotes, skills e MCP preservados)"
else
  echo "sync-local ok: clone $ROOT_ABS instalado em $AGENT_DIR (outros pacotes, skills e MCP preservados)"
fi
