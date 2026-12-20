# Desenvolvimento

Guia para instalar, rodar, testar, buildar e contribuir com o `pi-code-harness`.

## Requisitos

- Node.js v22+ (testado com v22.23.5).
- Pi 1.10+ no `PATH` (`pi --version`; o smoke/load test procura `pi` ou `PI_BIN`).
- npm para instalar as dependências de runtime do `web_fetch`.
- Opcional: Python 3 + Pillow para regenerar ícones do browser; Vite/TypeScript são instalados no `browser/` pelo `make browser-build`.

## Instalação e execução

```bash
# na raiz do repositório
npm install --omit=dev --no-audit --no-fund    # ou: make deps
pi -e "$PWD"                                    # carrega o pacote completo
pi install "$PWD"                               # instala no agent dir do Pi

# sincronização com o Pi do usuário
make sync        # cópia em ~/.local/share/pi-code-harness + instalação no Pi
make sync-local  # usa este clone diretamente no Pi (dev)
```

Para rodar isolado do agent dir global:

```bash
make pi
make pi PI_ARGS='-p "Responda apenas: ok" --no-session'
make models
```

O Makefile copia `models-store.json`/`models.json`, `settings.json` mínimo (provider/default model/thinking/enabledModels) e, se `COPY_AUTH=1` (default), `auth.json` para `.pi/pi-isolated`.

## Makefile

| Alvo | O que faz |
|---|---|
| `make deps` | Gera `node_modules` local a partir de `package-lock.json` (`npm install --omit=dev --no-audit --no-fund`) quando o stamp `node_modules/.package-lock.json` está desatualizado. |
| `make browser-build` | `cd browser && npm install --no-audit --no-fund && npm run build` (Vite gera `browser/dist`). |
| `make iso` | Cria/atualiza o agent dir isolado `.pi/pi-isolated`. |
| `make auth-refresh` | Copia o `auth.json` global atualizado para o agent dir isolado. |
| `make pi` / `make run` | `pi --agent-dir .pi/pi-isolated --no-approve -e "$ROOT" $(PI_ARGS)`. |
| `make models` | `pi ... -e "$ROOT" --list-models $(PI_ARGS)`. |
| `make test` | `npm test` (testes do projeto + extensão Chrome). |
| `make coverage` | `npm run test:coverage` (testes + cobertura mínima de 80% em `src/**`, `pi/**` e `browser/src/**`). |
| `make smoke` | `bash scripts/smoke.sh` (testes + carregamento isolado). |
| `make benchmark` | `bash scripts/benchmark.sh` (A/B em fixtures; sobrescreve `docs/benchmark.md`). |
| `make sync` | Copia o app para `SYNC_DIR` (default `~/.local/share/pi-code-harness`), instala deps na cópia, registra a cópia no Pi em `SYNC_AGENT_DIR` (default `GLOBAL_AGENT_DIR`) removendo antes instalações anteriores do próprio pacote, e instala/atualiza o ai-memory, o ponytail e o pi-web-access pelos métodos oficiais (`install.sh`/`ai-memory upgrade`/`ai-memory setup --yes --agent pi`, `pi install`/`pi update git:github.com/DietrichGebert/ponytail` e `pi install`/`pi update npm:pi-web-access`). |
| `make sync-local` | Executa `make deps`, registra `ROOT` (este clone) no Pi em `SYNC_AGENT_DIR` removendo a cópia/registro anterior do pacote e também instala/atualiza o ai-memory, o ponytail e o pi-web-access pelos métodos oficiais. |
| `make clean-iso` | Remove `.pi/pi-isolated`. |

Variáveis: `PI` (binário), `GLOBAL_AGENT_DIR`, `ISO_AGENT_DIR`, `PI_FLAGS` (`--no-approve` por padrão), `PI_ARGS`, `COPY_AUTH`, `PROVIDER`, `MODEL`, `THINKING`, `XDG_DATA_HOME`, `SYNC_DIR`, `SYNC_AGENT_DIR`; detalhes em [Configuração](configuracao.md#variáveis-de-ambiente).

### Sincronização (`scripts/sync.sh`)

- `make sync` (`scripts/sync.sh copy`): valida `SYNC_DIR` (não pode ser `/`, `$HOME`, o próprio repo ou subpasta dele), espelha o repositório com `rsync -a --delete` excluindo `.git`, `.pi`, `.agents`, `node_modules`, `browser/node_modules`, `browser/dist`, `claude-code` e `mcp.json`, roda `npm install --omit=dev` na cópia e chama `pi --agent-dir "$SYNC_AGENT_DIR" install "$SYNC_DIR"`.
- `make sync-local` (`scripts/sync.sh local`): exige `node_modules` no clone (o alvo depende de `make deps`), remove o registro de `SYNC_DIR` e de `ROOT`, e chama `pi --agent-dir "$SYNC_AGENT_DIR" install "$ROOT"`. Não apaga os arquivos da cópia antiga; ela apenas deixa de estar registrada.
- Antes de instalar, o script remove os registros anteriores de `ROOT` e `SYNC_DIR` via `pi remove` (ignorando `No matching package found`), evitando duplicar o mesmo pacote. O `pi install`/`remove` altera somente a declaração deste pacote em `settings.json`; outros pacotes, skills, prompts, MCP e configurações ficam intactos.
- O sync normal mantém o `node_modules` da cópia entre execuções (o `rsync --delete` não remove diretórios excluídos) e reespelha os demais arquivos, substituindo código antigo sem acumular arquivos.
- Em `make sync` e `make sync-local`, após registrar o pacote, o script integra o [ai-memory](https://github.com/akitaonrails/ai-memory) usando os métodos oficiais:
  - se `ai-memory` não está instalado (nem em `PATH` nem em `~/.local/bin/ai-memory`), baixa `https://github.com/akitaonrails/ai-memory/releases/latest/download/install.sh` (com `curl` ou `wget`) e executa com `sh`; o próprio `install.sh` verifica o checksum do release;
  - se já existe, executa `PI_CODING_AGENT_DIR="$AGENT_DIR" ai-memory upgrade`; se o upgrade não concluir (instalação gerenciada por pacote ou sem rede), emite aviso e segue com a versão instalada (exit 0);
  - aplica `PI_CODING_AGENT_DIR="$AGENT_DIR" ai-memory setup --yes --agent pi`, que configura serviço, MCP/agente Pi, hooks e skills oficiais e gera `$AGENT_DIR/extensions/ai-memory-pi.ts`. O setup é idempotente (reaplicar não duplica).
- Também em `make sync` e `make sync-local`, depois dos passos acima, o script instala/atualiza o pacote oficial do Pi [ponytail](https://github.com/DietrichGebert/ponytail) com `git`:
  - sem o registro `git:github.com/DietrichGebert/ponytail` em `settings.json`: executa `"$PI_BIN" --agent-dir "$AGENT_DIR" install git:github.com/DietrichGebert/ponytail` (o Pi clona em `$AGENT_DIR/git/github.com/DietrichGebert/ponytail`); falha de rede/git aborta o sync;
  - já registrado nessa fonte: executa `"$PI_BIN" --agent-dir "$AGENT_DIR" update git:github.com/DietrichGebert/ponytail`; se o update não concluir (sem rede ou falha no git), emite aviso e mantém a versão instalada;
  - se a entrada npm legada `npm:@dietrichgebert/ponytail` ainda estiver em `settings.json`, ela é removida com `pi remove` somente depois de o fonte oficial estar instalado/atualizado, evitando skills/extensão duplicadas; outros pacotes ficam intactos.
- Também instala/atualiza o `npm:pi-web-access` (`pi install` se ausente; `pi update` se já registrado, com aviso e manutenção da versão instalada em falha de rede/npm), que fornece `web_search`, `fetch_content` e `source_check` e é resolvido pelos subagentes em `<agent-dir>/npm/node_modules/pi-web-access/dist`.

## Testes

```bash
npm test
# roda os testes do projeto e da extensão Chrome (browser/tests/*.test.ts)

# testes + cobertura mínima de 80% de linhas em todo o projeto e na extensão
# (src/**, pi/** e browser/src/**; todos os arquivos precisam ser carregados)
npm run test:coverage
# ou: make coverage
```

O CI em `.github/workflows/ci.yml` instala as dependências do projeto e da extensão e roda `npm run test:coverage` em pull requests e pushes para `main`; qualquer teste falhando, arquivo sem cobertura ou cobertura total/por área abaixo de 80% deixa o check vermelho. Para bloquear o merge de forma obrigatória, marque o check `Tests and coverage (>= 80%)` como required em branch protection/ruleset do GitHub (repositório privado exige GitHub Pro ou torná-lo público).

| Arquivo | Cobertura |
|---|---|
| `tests/prompt.test.ts` | Seções do prompt, manuais das tools integradas, adaptação de nomes, substituição literal de `$` em snippets, listagem de tools. |
| `tests/reminders.test.ts` | Blocos de lembrete (env/git/deferred/agents/rules/data/atribuição), descoberta recursiva `.pi/rules`, `resources_discover` (`.pi/skills`/`.pi/prompts`), injeção única e perfis de subagente. |
| `tests/file-state.test.ts` | Normalização de path, read-before-edit, hash/estale, snapshot/restore, bloqueios e registros em `tool_result`. |
| `tests/action-guard.test.ts` | Classificação de risco, snippet, opções do seletor, bloqueio sem UI, opt-out de sessão/projeto e persistência. |
| `tests/tasks.test.ts` | CRUD, transições de status, snapshot/restore e persistência. |
| `tests/plan-mode.test.ts` | Entrada/saída, bloqueios de edit/write/subagent/bash, allowlist, aprovação UI/auto-approve, restauração em branch. |
| `tests/compaction.test.ts` | 9 seções, constraints, previousSummary/prefixo/instruções, fallback em erro/vazio. |
| `tests/skills-agents.test.ts` | Tool `skill`, `bash_background` (execução/timeout/notificação) e ativação de deferred/tool_search. |
| `tests/unified-agents.test.ts` | Frontmatter dos 4 perfis empacotados, read-only de Explore/Plan, delegação de general-purpose, `session-mode: fork` e presença no manual. |
| `tests/load.test.ts` | Existência dos recursos do manifesto e carregamento real de `pi -e "$ROOT" --help` em agent-dir temporário, verificando a flag `--pi-code-plan-auto-approve` e ausência de erro de extensão. |
| `pi/lib/guard-rules.test.ts` | Regras puras do guard (comandos e caminhos). |
| `pi/lib/guard-toggle.test.ts` | Flag `--guard-disabled`, `/guard` e status do rodapé. |
| `pi/lib/quota.test.ts` | Parsers e formatadores de quota Copilot/OpenCode Go. |
| `pi/subagents/config.test.ts` | Precedência de modelos, leitura/escrita de config e filtro do picker. |
| `browser/tests/*.test.ts` | Extensão Chrome: background (`cdp`, `tabGroups`, `relay`, `service-worker`, overlay, recording), tools, content scripts (`a11y`, overlay), offscreen e shared, com mocks de `chrome`/DOM. |

Os testes da extensão usam `browser/tests/register.mjs` (resolve imports sem extensão dos fontes da extensão) e `--experimental-transform-types` (suporta `parameter properties` do TypeScript no Node 22). A cobertura usa `scripts/check-coverage.mjs`: exige todos os fontes de `src/`, `pi/` e `browser/src/` carregados pelos testes e mínimo de 80% de linhas no total e em cada uma dessas áreas.

Smoke:

```bash
bash scripts/smoke.sh    # ou: make smoke
```

O script verifica `node_modules` presente, roda todos os testes, executa `pi --agent-dir <tmp> -e "$ROOT" --help`, exige `--pi-code-plan-auto-approve` no help e falha se aparecer `failed to load extension`/`error loading extension` no stderr.

## Browser

```bash
make browser-build
# equivale a: cd browser && npm install --no-audit --no-fund && npm run build
```

- Saída: `browser/dist/` com `manifest.json`, `offscreen.html`, `icons/` e `assets/{background,content,offscreen}.js`.
- Typecheck: `cd browser && npm run typecheck`.
- Carregar no Chrome: `chrome://extensions` → modo desenvolvedor → **Carregar sem compactação** → selecionar `browser/dist`.
- O ID da extensão é derivado do `key` em `browser/public/manifest.json`; o default aceito pelo relay é `bkpalidcolmdagdnaangpikcnablphej`. Para gerar novo par chave/ID: `node browser/scripts/make-key.mjs` e atualizar o manifest + `PI_BROWSER_EXTENSION_ID` (ou o default em `pi/extensions/browser-relay.ts`).
- Ícones: `python3 browser/scripts/make-icons.py` (Pillow + fonte DejaVu).

## Benchmark

```bash
bash scripts/benchmark.sh    # ou: make benchmark
```

- Copia `~/.pi/agent/auth.json` e `models-store.json` para um agent dir temporário com settings `opencode-go`/`deepseek-v4.1-flash`.
- Cria 3 fixtures Git temporárias (A: bug em `calc.js`; B: implementar `slugify`; C: validar porta em `config.js`) e roda `pi --no-session -p <prompt>` **sem** e **com** `-e "$ROOT"`, com `timeout 300` por execução; depois roda `npm test` em cada fixture e registra diff `git diff --stat`.
- Grava o resultado em `docs/benchmark.md` (sobrescreve o arquivo; a seção de leitura/limitações precisa ser reescrita/manter manualmente se desejado). Use `BENCH_KEEP=/caminho` para preservar cópias dos diretórios de fixture.
- Resultados atuais e limitações: [Benchmark](benchmark.md).

## Debug e solução de problemas

- **`Failed to load extension`/erro no carregamento**: rode `npm install --omit=dev` (ou `make deps`); `web-fetch` importa deps npm no topo. Verifique com `pi -e "$PWD" --help`.
- **`node_modules` ausente no smoke**: `bash scripts/smoke.sh` avisa para rodar `make deps`/`npm install`.
- **Sem rede/auth**: `quota` apenas avisa e usa cache; `web_fetch` falha com erro de rede; benchmark precisa de `~/.pi/agent/auth.json`.
- **Browser não conecta**: confirme `browser/dist` carregado, porta livre em `8809`–`8812` (ou `PI_BROWSER_RELAY_PORT`), ID da extensão batendo com `PI_BROWSER_EXTENSION_ID`/manifest e logs com `PI_BROWSER_DEBUG=1`.
- **Diálogo de confirmação repetitivo**: escolha `Sim, e não perguntar mais nesta sessão/projeto`; para reverter projeto remova `.pi/action-guard.json` ou ajuste `skipConfirmation: false`.
- **Plan mode sem UI**: use `--pi-code-plan-auto-approve` ou rode com UI; sem isso `exit_plan_mode` é negado.
- **Sessão/estado antigo**: `make clean-iso` limpa apenas o agent dir isolado; entries de sessão são restauradas do branch (`session_start`/`session_tree`).
- **Reset visual/debug**: `PI_BROWSER_DEBUG=1` para logs do relay; `git diff --check` antes de commitar.

## Convenções do repositório

- Superfície voltada ao modelo (prompts, manuais, descrições, `promptSnippet`, guidelines, perfis) em **inglês**, prescritiva e com restrições de uso; UI, comandos slash, notificações humanas e mensagens de configuração em **português**.
- Entries de sessão customizadas usam namespace `pi-code.*`; seção de prompt `pi_code_context`; arquivos de projeto em `.pi/`.
- Adicione extensões no manifesto `pi.extensions` na ordem correta (guard antes do harness) e mantenha dependências de runtime em `dependencies`, pacotes fornecidos pelo Pi em `peerDependencies`.
- Mudanças de comportamento devem acompanhar testes em `tests/`/`pi/lib/`/`pi/subagents/` e validação com `npm test`, `bash scripts/smoke.sh` e, quando aplicável, `make browser-build` + benchmark.
- Planos de execução históricos ficam em `.pi/plans/`; os atuais são `2026-12-20-pi-code-harness.md` e `2026-12-20-integrar-extensoes-agents-config.md`.

## Checklist de validação

```bash
npm test
bash scripts/smoke.sh
git diff --check
make browser-build            # ao mexer em browser/ ou relay
make pi PI_ARGS='--help'      # flags --guard-disabled e --pi-code-plan-auto-approve
bash scripts/benchmark.sh     # ao mexer em prompt/desempenho (atualiza docs/benchmark.md)
```
