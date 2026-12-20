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
#   AI_MEMORY_BIN  binário alternativo do ai-memory (default: PATH ou ~/.local/bin/ai-memory)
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
AGENT_DIR="$(cd "$AGENT_DIR" && pwd -P)"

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

package_registered() {
  [ -f "$AGENT_DIR/settings.json" ] || return 1
  node -e '
    const fs = require("fs");
    try {
      const s = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      process.exit(Array.isArray(s.packages) && s.packages.includes(process.argv[2]) ? 0 : 1);
    } catch {
      process.exit(1);
    }
  ' "$AGENT_DIR/settings.json" "$1"
}

sync_ponytail() {
  local source="git:github.com/DietrichGebert/ponytail"
  local legacy="npm:@dietrichgebert/ponytail"

  if package_registered "$source"; then
    echo "→ ponytail: atualizando pelo Pi ('pi update $source')"
    if ! "$PI_BIN" --agent-dir "$AGENT_DIR" update "$source"; then
      echo "aviso: ponytail update não concluiu (sem rede ou falha no git); mantendo a versão instalada." >&2
    fi
  else
    echo "→ ponytail: instalando pelo Pi ('pi install $source')"
    "$PI_BIN" --agent-dir "$AGENT_DIR" install "$source"
  fi

  if (package_registered "$legacy"); then
    echo "→ ponytail: removendo registro npm legado ($legacy) para não duplicar"
    "$PI_BIN" --agent-dir "$AGENT_DIR" remove "$legacy"
  fi
}

sync_web_access() {
  local source="npm:pi-web-access"

  if package_registered "$source"; then
    echo "→ web: atualizando pi-web-access ('pi update $source')"
    if ! "$PI_BIN" --agent-dir "$AGENT_DIR" update "$source"; then
      echo "aviso: pi-web-access update não concluiu (sem rede ou falha no npm); mantendo a versão instalada." >&2
    fi
  else
    echo "→ web: instalando pi-web-access ('pi install $source')"
    "$PI_BIN" --agent-dir "$AGENT_DIR" install "$source"
  fi
}

sync_ai_memory() {
  local ai_bin="${AI_MEMORY_BIN:-}"
  local installed_now=0
  local url="https://github.com/akitaonrails/ai-memory/releases/latest/download/install.sh"
  local tmp

  if [ -z "$ai_bin" ]; then
    if command -v ai-memory >/dev/null 2>&1; then
      ai_bin="$(command -v ai-memory)"
    elif [ -x "$HOME/.local/bin/ai-memory" ]; then
      ai_bin="$HOME/.local/bin/ai-memory"
    fi
  fi

  if [ -z "$ai_bin" ] || [ ! -x "$ai_bin" ]; then
    echo "→ ai-memory: baixando e instalando pelo install.sh oficial"
    tmp="$(mktemp "${TMPDIR:-/tmp}/ai-memory-install.XXXXXX")"
    if command -v curl >/dev/null 2>&1; then
      if ! curl -fsSL "$url" -o "$tmp"; then
        rm -f "$tmp"
        die "falha ao baixar o install.sh oficial do ai-memory"
      fi
    elif command -v wget >/dev/null 2>&1; then
      if ! wget -qO "$tmp" "$url"; then
        rm -f "$tmp"
        die "falha ao baixar o install.sh oficial do ai-memory"
      fi
    else
      rm -f "$tmp"
      die "curl ou wget é necessário para instalar o ai-memory"
    fi
    if ! sh "$tmp"; then
      rm -f "$tmp"
      die "install.sh oficial do ai-memory falhou"
    fi
    rm -f "$tmp"
    installed_now=1
    ai_bin="${AI_MEMORY_BIN_DIR:-$HOME/.local/bin}/ai-memory"
    if [ ! -x "$ai_bin" ]; then
      ai_bin="$(command -v ai-memory 2>/dev/null || true)"
    fi
    if [ -z "$ai_bin" ] || [ ! -x "$ai_bin" ]; then
      die "ai-memory não encontrado após a instalação oficial (adicione ~/.local/bin ao PATH)"
    fi
  fi

  if [ "$installed_now" = "1" ]; then
    echo "→ ai-memory: instalado ($("$ai_bin" --version 2>/dev/null | head -n 1))"
  else
    echo "→ ai-memory: atualizando com o comando oficial 'ai-memory upgrade'"
    if ! PI_CODING_AGENT_DIR="$AGENT_DIR" "$ai_bin" upgrade; then
      echo "aviso: ai-memory upgrade não concluiu (instalação gerenciada por pacote ou sem rede); mantendo a versão instalada." >&2
    fi
  fi

  echo "→ ai-memory: aplicando setup --yes --agent pi em $AGENT_DIR"
  PI_CODING_AGENT_DIR="$AGENT_DIR" "$ai_bin" setup --yes --agent pi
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

sync_ai_memory
sync_ponytail
sync_web_access

if [ "$MODE" = "copy" ]; then
  echo "sync ok: cópia $SYNC_DIR instalada em $AGENT_DIR; ai-memory, ponytail e pi-web-access instalados/atualizados (outros pacotes, skills e MCP preservados)"
else
  echo "sync-local ok: clone $ROOT_ABS instalado em $AGENT_DIR; ai-memory, ponytail e pi-web-access instalados/atualizados (outros pacotes, skills e MCP preservados)"
fi
