# Integrar extensões do agents-config ao pi-claude (harness único) — plano

- Status: concluído — validado (testes, smoke, build do browser e benchmark)
- Atualizado: 2026-12-20
- Próximo passo: nenhum — plano aplicado e validado

## Objetivo
Vendorizar no `pi-claude` as extensões `ask_user_question`, `browser-relay`, `quota`, `web_fetch`, `subagents` e a extensão Chrome `browser/`, com suas dependências de apoio; unificar o subagente do harness e do `subagents` em um único mecanismo (perfis Claude Code sobre o `subagents` existente), removendo a tool `agent` própria; validar com testes, smoke de carregamento e benchmark A/B.

## Pressupostos
- Layout espelhado em `pi/` (`pi/extensions`, `pi/subagents`, `pi/lib`, `pi/agents`) para manter os imports relativos do `subagents` (`../extensions/guard.ts`, `../extensions/web-fetch.ts`, `../agents`) sem alterar código copiado.
- `agents-config` global permanece intocado; o pacote `pi-claude` passa a conter seus próprios arquivos.
- Unificação dos subagentes: adotar a extensão `pi/subagents` como o único sistema de subagentes; remover `src/agents.ts`, `src/agents-core.ts` e a tool `agent`; criar perfis unificados em `pi/agents/` (`Explore`, `Plan`, `general-purpose`, `fork`) combinando os prompts/regras do harness e do `scout`/`worker` (auto-exit, `ask_question`, delegação, fork).
- **Padrão Claude Code:** toda a superfície voltada ao modelo (prompt de sistema, manuais, descrições/promptSnippets/guidelines de tools e prompts de agentes) deve seguir o mesmo contrato do harness já existente — instruções em inglês, prescritivas (quando usar, restrições, segurança, verificação, exemplos) e adaptadas aos nomes de tools do Pi. Código, comandos e UI voltados ao usuário (ex.: `/cota`, mensagens de status) podem continuar em português; não copiar descrições/comportamento legado em português sem adaptação.
- `browser/` versiona só fonte/configs/lock (sem `node_modules` nem `dist`, já ignorados no projeto original); build via `make browser-build`.
- Dependências npm do `web_fetch` (`@mozilla/readability`, `linkedom`, `turndown`, `unpdf`) entram no `package.json` do `pi-claude`; `npm install --omit=dev` gera `node_modules` local (ignorado) e `package-lock.json`.

## Requisitos
- R1: copiar `ask-user-question.ts`, `browser-relay.ts`, `quota.ts`, `web-fetch.ts`, `subagents/` e `browser/` para o pacote → Tarefa 1
- R2: copiar os arquivos de apoio obrigatórios (`guard.ts`, `lib/guard-rules.ts`, `lib/quota.ts`, testes, licença, `pi/agents/`) → Tarefa 1
- R3: atualizar `package.json` (manifest `pi.extensions` com todas as extensões, deps do web-fetch) e instalar deps → Tarefa 2
- R4: unificar subagentes: remover tool `agent` própria, perfis unificados em `pi/agents/`, prompt/constantes apontando para `subagent`, `subagent_message`, `subagents_list`, `ask_question` → Tarefa 3
- R5: atualizar o prompt/manuais para mencionar `ask_user_question`, `web_fetch`, `browser_*`, `/cota`/quota e subagentes unificados → Tarefa 3
- R6: Makefile/scripts rodando o pacote inteiro (`-e "$ROOT"`), alvos `deps`/`browser-build`, smoke carregando o pacote completo → Tarefa 4
- R7: testes unitários (harness + copiados + perfis unificados) e benchmark A/B reexecutado → Tarefa 5
- R8: documentação/README atualizados com extensões, dependências, browser e uso → Tarefa 5
- R9: superfície voltada ao modelo das extensões vendorizadas adaptada ao padrão Claude Code (descrições/manuais/guidelines nos mesmos moldes do harness) → Tarefa 3

## Contexto e achados
- `agents-config/pi/extensions/quota.ts` importa `../lib/quota.ts`; `web-fetch.ts` importa `@mozilla/readability`, `linkedom`, `turndown` (e `unpdf` para PDFs).
- `agents-config/pi/subagents/index.ts` referencia `../extensions/guard.ts`, `../extensions/web-fetch.ts` e `../agents/*.md`; carrega `subagent-done.ts` e `mailbox.ts` nos filhos; `guard.ts` importa `../lib/guard-rules.ts`.
- `agents-config/pi/subagents/status.ts` usa a raiz do pacote para `config.json` opcional; ausência cai no default.
- `agents-config/browser` contém fonte (src, public, scripts, configs Vite/TS), `package.json` e `package-lock.json`; `node_modules/` (44M) e `dist/` são ignorados.
- `src/agents.ts`/`src/agents-core.ts` atuais: tool `agent` com perfis Explore/Plan/general-purpose/fork e spawn `pi --print`; o `subagents` existente já tem sessões, mailbox, `ask_question`, model picker, status, fork e carregamento explícito de guard/web-fetch.
- Testes existentes do `agents-config`: `pi/lib/guard-rules.test.ts`, `guard-toggle.test.ts`, `quota.test.ts`, `pi/subagents/config.test.ts`.
- `scripts/benchmark.sh`, `scripts/smoke.sh`, `tests/load.test.ts` e `Makefile` ainda apontam `-e .../src/index.ts`; precisam passar a carregar o pacote (`-e "$ROOT"`).
- `package.json` atual tem `peerDependencies` (`pi-coding-agent`, `pi-ai`, `typebox`) e `pi` manifest só com `src/index.ts`, skills e prompts.

## Review focus
- `pi/extensions/web-fetch.ts` carrega sem erro com as deps instaladas → smoke com `-e "$ROOT"` → Tarefa 4/5
- `pi/subagents/index.ts` encontra `guard.ts`, `web-fetch.ts` e os 4 perfis unificados → teste de perfis + smoke → Tarefa 3/5
- Remoção da tool `agent`: prompt não referencia mais `agent` como tool própria (só `subagent`), testes atualizados → Tarefa 3
- Descrições/promptSnippets/guidelines de `ask_user_question`, `web_fetch`, `browser_*`, `subagent`, `subagent_message`, `subagents_list` e `ask_question` seguem o padrão Claude Code (inglês, prescritivo, com restrições de uso) e aparecem nos manuais do prompt; sem instruções legadas em português voltadas ao modelo → Tarefa 3
- Subagente filho continua com guard/web-fetch e perfil correto; `fork` herda sessão → teste/inspeção estática → Tarefa 3/5
- `browser/` builda com `make browser-build` e `browser-relay` registra `browser_*` sem conflito de porta no carregamento → Tarefa 2/4/5
- `make pi` em agent-dir isolado carrega o pacote inteiro sem depender de pacotes globais → smoke/Makefile → Tarefa 4/5

## Tarefas

### Tarefa 1: Vendorizar extensões, apoio e browser
**Arquivos:** criar `pi/extensions/{ask-user-question,browser-relay,quota,web-fetch,guard}.ts`, `pi/lib/{quota,guard-rules}.ts`, `pi/lib/{quota,guard-rules,guard-toggle}.test.ts`, `pi/subagents/**` (inclui `config.test.ts`, `LICENSE`, `tools/safe-bash.ts`), `pi/agents/*.md` (perfis unificados), `browser/**` (fonte/configs/lock, sem `node_modules`/`dist`)
**Consome:** `/home/marcos/Projetos/agents-config` (leitura)
**Produz:** árvore vendorizada com layout de `pi/`
- [x] Copiar extensões, `pi/subagents` e `browser` preservando permissões e estrutura; excluir `browser/node_modules` e `browser/dist`
- [x] Copiar arquivos de apoio: `guard.ts`, `lib/guard-rules.ts`, `lib/quota.ts` e testes correspondentes
- [x] Criar `pi/agents/Explore.md`, `Plan.md`, `general-purpose.md`, `fork.md` com frontmatter do `subagents` e prompts mesclados (scout/worker + perfis do harness; `fork` com `session-mode: fork`)
- [x] Verificar: `test -f` nos arquivos esperados; `node --test pi/lib/*.test.ts pi/subagents/*.test.ts` → passam (26/26)

### Tarefa 2: Manifesto e dependências do pacote
**Arquivos:** modificar `package.json`; gerar `package-lock.json`; instalar `node_modules` local
**Consome:** deps do `agents-config/package.json`; manifest de Tarefa 1
**Produz:** `pi.extensions` com `./src/index.ts`, `./pi/extensions/ask-user-question.ts`, `./pi/extensions/guard.ts`, `./pi/extensions/quota.ts`, `./pi/extensions/browser-relay.ts`, `./pi/extensions/web-fetch.ts`, `./pi/subagents/index.ts`; `dependencies` do web-fetch
- [x] Adicionar deps `@mozilla/readability`, `linkedom`, `turndown`, `unpdf` e manifesto de extensões
- [x] Rodar `npm install --omit=dev --no-audit --no-fund`; confirmar `package-lock.json`
- [x] Ajustar `scripts.test` para incluir testes copiados (`tests/*.test.ts pi/lib/*.test.ts pi/subagents/*.test.ts`)
- [x] Verificar: `node --test tests/prompt.test.ts pi/lib/guard-rules.test.ts pi/subagents/config.test.ts` → passam

### Tarefa 3: Unificar subagentes e adaptar superfície ao padrão Claude Code
**Arquivos:** remover `src/agents.ts`, `src/agents-core.ts`; modificar `src/index.ts`, `src/prompt.ts`, `src/constants.ts`, `resources/prompts/claude-system.md`, `tests/prompt.test.ts`, `tests/skills-agents.test.ts`; adaptar descrições/promptSnippets/guidelines em `pi/extensions/{ask-user-question,web-fetch,browser-relay}.ts`, `pi/subagents/index.ts` e `pi/subagents/subagent-done.ts`; criar `tests/unified-agents.test.ts`
**Consome:** `pi/agents/*.md` (Tarefa 1); `pi/subagents` (Tarefa 1)
**Produz:** prompt com manuais de `subagent`/`subagent_message`/`subagents_list`/`ask_question`/`ask_user_question`/`web_fetch`/`browser_*`; constantes de agentes unificados; nenhum `installAgents` no entrypoint; tools vendorizadas com contrato model-facing estilo Claude Code
- [x] Remover a tool `agent` e seus módulos/testes específicos; manter `skill`, `bash_background` e deferred tools
- [x] Adaptar `src/constants.ts`/`reminders.ts` para listar os 4 perfis unificados e os deferred tools
- [x] Reescrever manual de subagentes no prompt para o schema real do `subagent` (`agent`, `task`, `name`, `model`, `cwd`), async/notificação, `subagent_message`, `subagents_list`, `ask_question` e regras de delegação/verificação
- [x] Reescrever em inglês/padrão Claude Code as descrições/promptSnippets/guidelines voltadas ao modelo das extensões vendorizadas (`subagent`, `subagent_message`, `subagents_list`, `ask_user_question`, `web_fetch`, `browser_*`, `ask_question`) e adicionar seus manuais ao `claude-system.md`; manter em português apenas UI/comandos/notas ao usuário (`/cota`, status, mensagens de erro humanas)
- [x] Mencionar `ask_user_question`, `web_fetch`, `browser_*` quando disponíveis e `/cota`/quota no README (não no prompt do modelo onde não precisa)
- [x] Teste: `tests/unified-agents.test.ts` lê `pi/agents/*.md` e verifica nomes, `fork` com `session-mode: fork`, tools read-only de Explore/Plan; `tests/prompt.test.ts` não referencia `agent` próprio, contém `subagent` e os manuais das tools integradas
- [x] Verificar: `node --test tests/prompt.test.ts tests/unified-agents.test.ts tests/skills-agents.test.ts` → passam

### Tarefa 4: Makefile/scripts para carregar o pacote completo
**Arquivos:** modificar `Makefile`, `scripts/smoke.sh`, `scripts/benchmark.sh`, `tests/load.test.ts`
**Consome:** `package.json` (Tarefa 2); extensões vendorizadas
**Produz:** `make deps`, `make browser-build`; `make pi/models` com `-e "$(ROOT)"`; smoke/benchmark/load test usando `-e "$ROOT"`
- [x] `Makefile`: `deps` (`npm install --omit=dev --no-audit --no-fund`), `browser-build` (`cd browser && npm install && npm run build`), `pi`/`models` dependem de `deps` e carregam `-e "$(ROOT)"`; manter isolamento `--agent-dir`/`--no-approve`
- [x] `scripts/smoke.sh`, `scripts/benchmark.sh`, `tests/load.test.ts`: trocar `-e src/index.ts` por `-e "$ROOT"`; smoke confirma carregamento sem erros de extensão (incluindo web-fetch/subagents/quota/browser)
- [x] `scripts/benchmark.sh`: registrar que o harness agora carrega o pacote inteiro
- [x] Verificar: `bash scripts/smoke.sh` → exit 0 sem erros de extensão; `make pi PI_ARGS='--help'` → flag do harness listada

### Tarefa 5: Validação, benchmark e documentação
**Arquivos:** modificar `README.md`, `docs/benchmark.md`; atualizar `.pi/plans/2026-12-20-pi-claude-harness.md` (referência) se necessário
**Consome:** tarefas 1–4
**Produz:** testes completos passando, benchmark reexecutado, README com extensões/browser/deps
- [x] Rodar `node --test tests/*.test.ts pi/lib/*.test.ts pi/subagents/*.test.ts` → todos passam (65/65)
- [x] Rodar `bash scripts/smoke.sh` → exit 0
- [x] Rodar `bash scripts/benchmark.sh` (ou `make benchmark`) com `deepseek-v4.1-flash`; atualizar `docs/benchmark.md` e confirmar sem regressão (6/6 passam)
- [x] Atualizar `README.md`: lista de extensões integradas, deps `npm install`, `make deps`, `make browser-build`/Chrome unpacked, subagentes unificados, quota `/cota`, isolamento via Makefile
- [x] Verificar: `bash scripts/smoke.sh` e `node --test ...` finais passam; `git diff --check` limpo

## Arquivos afetados
- `pi/extensions/{ask-user-question,browser-relay,quota,web-fetch,guard}.ts` — extensões vendorizadas
- `pi/lib/{quota,guard-rules}.ts` + testes — apoio e lógica pura
- `pi/subagents/**` — extensão de subagentes, helpers, testes e LICENSE
- `pi/agents/{Explore,Plan,general-purpose,fork}.md` — perfis unificados
- `browser/**` — extensão Chrome MV3 (fonte/configs/lock; sem node_modules/dist)
- `package.json`, `package-lock.json` — manifest de extensões e deps do web-fetch
- `src/index.ts`, `src/prompt.ts`, `src/constants.ts`, `resources/prompts/claude-system.md` — remoção da tool agent e novos manuais
- `pi/extensions/{ask-user-question,web-fetch,browser-relay}.ts`, `pi/subagents/{index,subagent-done}.ts` — descrições/promptSnippets/guidelines adaptadas ao padrão Claude Code
- `src/agents.ts`, `src/agents-core.ts` — remover
- `tests/{prompt,skills-agents,load}.test.ts`, `tests/unified-agents.test.ts` — testes atualizados
- `Makefile`, `scripts/{smoke,benchmark}.sh` — carregar pacote completo e deps/browser
- `README.md`, `docs/benchmark.md` — documentação e resultados

## Validação
- `node --test tests/*.test.ts pi/lib/*.test.ts pi/subagents/*.test.ts` → todos passam
- `bash scripts/smoke.sh` → exit 0, extensões vendorizadas carregam no agent-dir isolado sem `failed to load extension`
- `make pi PI_ARGS='-p "Responda apenas: ok" --no-session'` → exit 0, resposta `ok`
- `bash scripts/benchmark.sh` → 6 execuções completas (baseline/harness × 3 tarefas) registradas em `docs/benchmark.md`

## Decisões
- 2026-12-20 — integrar via cópia vendorizada em `pi/` (não referenciar `agents-config` externo) — portabilidade e isolamento
- 2026-12-20 — unificar no `subagents` existente (remover tool `agent` própria) — escolha do usuário: “pegar o melhor dos dois e juntar em um só”
- 2026-12-20 — adaptar toda a superfície model-facing das extensões vendorizadas ao padrão Claude Code (prompt/descrições/guidelines em inglês prescritivo), mantendo código/UI/comandos em português — direção do usuário na aprovação
- 2026-12-20 — `browser/` sem `node_modules`/`dist` — build reproduzível via `make browser-build`
- 2026-12-20 — carregar o pacote pelo diretório (`-e "$ROOT"`) — inclui todas as extensões/skills/prompts do manifesto
- 2026-12-20 — plano aprovado, mas execução adiada pelo usuário — não editar código até novo pedido
- 2026-12-20 — confirmação do `action-guard` exibida ao usuário em português amigável (título claro, explicação da ação, trecho detectado e comando completo limitado); razões de bloqueio enviadas ao modelo em inglês; `/guard` e demais UI seguem em português — pedido do usuário
- 2026-12-20 — `guard.ts` antes de `src/index.ts` no manifesto (bloqueios rígidos precedem a confirmação); `guard-rules.ts` com motivos em inglês para o modelo
- 2026-12-20 — `quota` só consulta rede no `session_start` quando há UI; headless/benchmark não atrasam e `/cota` consulta sob demanda
- 2026-12-20 — perfis unificados sem `model`/`thinking` fixos (herdam a configuração do agent dir) e `auto-exit: true`; `general-purpose` delega para `Explore`/`Plan`; `fork` usa `session-mode: fork`; `skill`/`tool_search` ficaram fora dos perfis filhos (filho roda `--no-extensions` e só carrega extensões de tool conhecidas)
- 2026-12-20 — `prompt-snippets.ts`/`snippets/` do `agents-config` ficaram fora (não faziam parte dos requisitos)
- 2026-12-20 — `browser-relay` passou a expor `promptSnippet` e guidelines; `web-fetch` ganhou guidelines; descrições de `subagent`/`subagents_list` adaptadas ao schema real; `checklist` de UI/comandos em português mantido

## Erros
| Erro | Tentativa | Resolução |
|---|---|---|
| `tests/unified-agents.test.ts` não lia `subagent_agents` | primeira execução | parser do teste aceita `_` no nome da chave (`[a-z_-]+`) |
| `classifyAction` retornava `snippet` vazio | teste de trecho detectado | `commandSegment` recebeu `match.index + match[0].length` como fim |

## Riscos e rollback
- Deps do `web_fetch`/npm indisponíveis ou versões divergentes → lockfile copiado do agents-config como referência, `npm install` registra lock no repo; rollback removendo deps/arquivos e restaurando package.json.
- Conflito entre `guard` e `action-guard` (duplo bloqueio/confirmação) → manter ordem `guard` antes de `action-guard` no manifesto e testar bloqueios; rollback: remover `guard.ts` do manifesto mantendo só para subagentes, ou ajustar ordem.
- `subagents` filho não achar guard/web-fetch/agents após mover layout → layout espelhado mantém caminhos; smoke/teste de perfis; rollback de caminhos.
- Perfis unificados mudarem comportamento de subagentes (delegação/ask_question/fork) → testes de frontmatter e smoke; rollback: manter `scout`/`worker` originais copiados.
- Browser build pesado/porta 8809 em uso → build manual via `make browser-build`; relay já usa candidatos de porta 8809–8812; não bloquear carregamento do Pi.
- Cópia de licenças/atribuição (MIT do ask-user/subagents) → preservar LICENSE/comentários de origem; não publicar sem revisar.
- Rollback geral: `git revert` do commit da mudança ou remover `pi/`, `browser/` e restaurar `package.json`/`src/index.ts` da versão anterior.

## Fora de escopo
- Copiar skills/prompts/agentes não listados do `agents-config` (`browser-use`, `web-debug`, `youtube-transcript`, `init`, `memory`) e `prompt-snippets.ts`/`snippets/`
- Alterar o pacote global `agents-config` ou instalar no `~/.pi/agent` real
- Incluir `browser/node_modules`/`dist` no Git
- Reescrever o código interno do `subagents` além do necessário para perfis unificados/adaptação de caminhos
