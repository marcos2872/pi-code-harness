# Harness pi-code no Pi — plano

- Status: concluído
- Atualizado: 2026-12-20
- Próximo passo: nenhum — validado (testes, smoke e benchmark registrados)

## Objetivo
Criar neste repositório um pacote Pi (`pi-code-harness`) que reproduza o harness pi-code sobre o Pi 1.10.0 — prompt operacional, lembretes dinâmicos, ferramentas/skills/agentes, enforcement de estado de arquivo, permissões, tasks, plan mode, compactação e tools em background — validado por smoke tests e benchmark A/B com `opencode-go/deepseek-v4.1-flash`.

## Pressupostos
- Base: Pi 1.10.0 instalado; o harness é extensão Pi + recursos do pacote (`skills/`, `prompts/`), sem fork do binário e sem alterar `~/.pi/agent/settings.json` nem `agents-config` nesta fase.
- Nomes das ferramentas nativas do Pi permanecem em minúsculo (`read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`); os textos de referência são adaptados para esses nomes em vez de renomear tools.
- Reutiliza ferramentas já presentes no ambiente quando existirem (`subagent`, `ask_user_question`, `guard`, `web_fetch`), mas o core do harness não depende delas para carregar.
- Pacote carregado/testado em agent-dir isolado (`/tmp/pi-code-test`) e via `pi -e`; benchmark usa repositórios temporários.
- Conteúdo dos prompts/skills vem de material de referência local capturado (diretório ignorado, capturas + docs embutidos) e será adaptado/reescrito para Pi.

## Requisitos
- R1: system prompt estilo pi-code (identidade, segurança, sistema, tarefas, ações com cuidado, uso de tools, comunicação, contexto) adaptado ao Pi → Tarefa 1
- R2: `system-reminders` de sessão/contexto (ambiente, git/status, data, atribuição, modelo, skills/agentes/tools adiadas) sem duplicar por turno → Tarefa 2
- R3: read-before-edit e detecção de arquivo alterado após leitura, persistido na sessão, bloqueando `edit`/`write` inválidos → Tarefa 3
- R4: camada de confirmação/bloqueio para ações destrutivas ou externas, complementando (não substituindo) o `guard` → Tarefa 3
- R5: task tracker persistente (`task_create`, `task_get`, `task_list`, `task_update`) + `/tasks` → Tarefa 4
- R6: plan mode read-only com `enter_plan_mode`/`exit_plan_mode`, `/plan`, aprovação e restauração de tools → Tarefa 4
- R7: compactação no formato pi-code (9 seções, constraints de segurança verbatim, prefixo de turno dividido, resumo anterior, fallback para compactação padrão) → Tarefa 6
- R8: `skill` tool + skills adaptadas, `agent` tool com perfis Explore/Plan/general-purpose/fork, `bash_background` com notificação, e tools secundárias via `tool_search`/exposure deferred → Tarefa 5
- R9: smoke tests de carregamento/captura de request + benchmark A/B em 3 tarefas reais → Tarefa 7

## Contexto e achados
- Material de referência local em diretório ignorado — capturas de prompt, lembretes, tool descriptions e parâmetros de requisição usados como base para adaptar o harness ao Pi.
- Docs e skills extraídos no mesmo material de referência — `harness-audit`, `prompt-audit`, `agent-design`, `tool-use-concepts` e arquivos `SKILL-*.md`.
- `pi-coding-agent/docs/extensions.md`, `compaction.md`, `skills.md`, `packages.md`, `settings.md` — `before_agent_start`, `context`, `tool_call`, `tool_result`, `session_before_compact`, `resources_discover`, tools com `exposure: "deferred"`, `tool_search` nativo, `customPrompt`/sections.
- `pi-coding-agent/examples/extensions/{plan-mode,todo,custom-compaction,permission-gate,protected-paths,subagent}` — referência de implementação dos hooks.
- `agents-config/pi/{subagents,extensions/guard.ts,extensions/ask-user-question.ts,agents/*.md}` — extensões já instaladas e perfis existentes.
- Limitação conhecida: o binário do Pi 1.10.0 tem prompts/descrições nativas curtas; o harness reforça o contrato no system prompt e em hooks, sem sobrescrever a implementação das tools nativas.

## Review focus
- `edit`/`write` em arquivo não lido ou alterado depois da leitura → `tool_call` bloqueado com erro claro → teste Tarefa 3.
- `write` em arquivo novo → permitido; `write` de sobrescrita exige leitura → teste Tarefa 3.
- `plan_mode` ativo → `edit`/`write` bloqueados, bash fora da allowlist bloqueado; `exit_plan_mode` com UI pede aprovação → teste Tarefa 4.
- `task_*` após reload/branch → estado reconstruído dos entries da sessão → teste Tarefa 4.
- compactação com `previousSummary` e `turnPrefixMessages` → resumo contém as 9 seções e preserva constraints → teste Tarefa 6.
- extensão em agent-dir limpo → carrega sem erro e registra as tools esperadas → smoke Tarefa 7.

## Tarefas

### Tarefa 1: Scaffold do pacote e prompt principal
**Arquivos:** criar `package.json`, `src/index.ts`, `src/prompt.ts`, `resources/prompts/pi-code-system.md`, `tests/prompt.test.ts`, `README.md`
**Consome:** capturas locais (diretório ignorado); docs do Pi (`extensions.md`, `packages.md`)
**Produz:** `installPrompt(pi)`, `buildPiCodePrompt(options): string`, constante `PI_CODE_PROMPT_PATH`; pacote com `keywords:["pi-package"]` e manifesto `pi` apontando `extensions: ["./src/index.ts"]`
- [x] Criar manifesto e entrypoint que chama os instaladores das demais tarefas (stubs até existirem)
- [x] Adaptar o prompt completo (seções System, Doing tasks, Executing actions with care, Using your tools, Tone and style, Text output, Context management) trocando `Bash/Read/Edit/Write/Agent/Skill/TaskCreate` pelos nomes Pi
- [x] Em `before_agent_start`, usar `systemPromptOptions.customPrompt` com o prompt adaptado + lista de tools ativas/rules gerada dos `toolSnippets`/`toolGuidelines`; preservar seções `contextFiles`, `skills`, `cwd`, `model`
- [x] Teste: `tests/prompt.test.ts` asserta presença das seções, ausência de nomes estrangeiros sem tradução, e que `buildPiCodePrompt` inclui a lista de tools ativas
- [x] Verificar: `node --test tests/prompt.test.ts` → todos passam

### Tarefa 2: Lembretes dinâmicos e recursos `.pi/`
**Arquivos:** criar `src/reminders.ts`, `tests/reminders.test.ts`; modificar `src/index.ts`
**Consome:** `installPrompt` da Tarefa 1; `ExtensionContext`
**Produz:** `buildSessionReminders(ctx, options): string[]`, `installReminders(pi)`, `installPiCodeResources(pi)`
- [x] Coletar cwd, shell/OS, status git/branch/commits, data, atribuição de commit/PR e lista de agentes/tools adiadas; injetar uma vez por sessão via `systemPromptOptions.sections.pi_code_context` (sem re-renderizar por turno)
- [x] `resources_discover` adiciona `.pi/skills` (skills) e `.pi/prompts` (prompts) do projeto quando existirem; injetar `.pi/rules/*.md` como texto no prompt de sessão
- [x] Teste: `tests/reminders.test.ts` com fs temporário e ctx fake verifica git/date/attribution, sem duplicação em dois `before_agent_start`, e descoberta de `.pi/rules`
- [x] Verificar: `node --test tests/reminders.test.ts` → todos passam

### Tarefa 3: Estado de arquivo, read-before-edit e guardrails
**Arquivos:** criar `src/file-state.ts`, `src/action-guard.ts`, `tests/file-state.test.ts`, `tests/action-guard.test.ts`; modificar `src/index.ts`
**Consome:** eventos `tool_call`/`tool_result`/`session_start`/`session_tree` do Pi
**Produz:** `installFileState(pi)`, `installActionGuard(pi)`, entrada de sessão `pi-code.file-state`
- [x] Registrar leituras de `read` (path resolvido, offset/limit, sha256 do arquivo) em memória e persistir em `pi.appendEntry`; reconstruir em `session_start`/`session_tree`
- [x] Bloquear `edit` sem leitura prévia e `edit`/`write` quando o hash atual difere do lido; permitir `write` em arquivo inexistente; devolver `{block:true, reason}` no formato de bloqueio do Pi
- [x] Em `tool_call` de `bash`, pedir confirmação via `ctx.ui.confirm` (quando há UI) para ações destrutivas/externas não cobertas pelo `guard`; em modo sem UI, bloquear por padrão; manter `guard` intacto
- [x] Testes: leitura → edit ok; edit sem read bloqueado; arquivo modificado após read bloqueado; write novo permitido; write sobrescrita sem read bloqueado; reconstrução de estado
- [x] Verificar: `node --test tests/file-state.test.ts tests/action-guard.test.ts` → todos passam

### Tarefa 4: Task tracker e plan mode
**Arquivos:** criar `src/tasks.ts`, `src/plan-mode.ts`, `tests/tasks.test.ts`, `tests/plan-mode.test.ts`; modificar `src/index.ts`
**Consome:** `FileState`/`tool_call` hooks; `ExtensionAPI.registerTool/registerCommand`
**Produz:** tools `task_create`, `task_update`, `task_get`, `task_list`; tools `enter_plan_mode`, `exit_plan_mode`; comandos `/tasks`, `/plan`; entries `pi-code.tasks` e `pi-code.plan-mode`
- [x] Implementar CRUD de tasks com estado persistido em entries e reconstrução no `session_start`/`session_tree`; status widget opcional
- [x] Implementar plan mode: ao entrar, salvar toolset ativo e remover `edit`/`write`; bloquear `bash` fora de allowlist read-only; em `exit_plan_mode` mostrar plano e pedir aprovação (UI); sem UI, respeitar flag/negar com instrução; restaurar toolset ao sair
- [x] Testes com ctx fake: tasks criam/atualizam/sobrevivem a reload; plan mode bloqueia edit/write/bash inseguro e restaura tools
- [x] Verificar: `node --test tests/tasks.test.ts tests/plan-mode.test.ts` → todos passam

### Tarefa 5: Skills, agentes, background e deferred tools
**Arquivos:** criar `src/skills.ts`, `src/agents.ts`, `src/background-bash.ts`, `skills/*/SKILL.md` (adaptadas), `tests/skills-agents.test.ts`; modificar `src/index.ts`, `package.json`
**Consome:** `event.systemPromptOptions.skills`; CLI `pi` disponível no mesmo binário; `pi.sendMessage`/`pi.sendUserMessage`
**Produz:** tool `skill` (carrega `SKILL.md` por nome), tool `agent` (perfis `Explore`, `Plan`, `general-purpose`, `fork`), tool `bash_background` (spawn + notificação), exposição deferred + ativação do `tool_search`
- [x] `skill`: registrar tool direta que devolve conteúdo do `SKILL.md` resolvido pelo nome descoberto; portar skills genéricas úteis (ex.: code-review, simplify, verify/dataviz) adaptadas a Pi
- [x] `agent`: perfis com prompt e allowlist de tools (Explore/Plan read-only; general-purpose completo; fork herda sessão via `--fork` quando há arquivo de sessão); executar `pi --print` filho; modo `run_in_background` envia notificação quando termina
- [x] `bash_background`: executar comando com timeout, devolver id, ao sair enviar mensagem de notificação com saída; registrar `task_*`, `enter/exit_plan_mode` e `bash_background` como `exposure: "deferred"` e garantir `tool_search` ativo no startup
- [x] Testes: `skill` resolve e retorna conteúdo; perfis geram prompts/allowlists certas; `bash_background` dispara comando curto e produz notificação; `tool_search` lista tool adiadas (se executável no teste)
- [x] Verificar: `node --test tests/skills-agents.test.ts` → todos passam

### Tarefa 6: Compactação estilo pi-code
**Arquivos:** criar `src/compaction.ts`, `tests/compaction.test.ts`; modificar `src/index.ts`
**Consome:** `session_before_compact`; `serializeConversation`, `convertToLlm`, `ctx.modelRegistry.complete`
**Produz:** `buildCompactionPrompt(args): string`, `installCompaction(pi)`
- [x] Montar prompt com as 9 seções do pi-code (pedido/intenção, conceitos, arquivos/código, erros/fixes, solução, mensagens do usuário, pendências, trabalho atual, próximo passo), preservando constraints de segurança verbatim
- [x] Incluir `previousSummary`, `messagesToSummarize` e `turnPrefixMessages` serializados; chamar modelo configurado (mesmo modelo da sessão por padrão) e devolver `compaction` com `usage`; em erro/abort retornar `undefined` para cair na compactação padrão
- [x] Teste: `tests/compaction.test.ts` asserta seções, ordem, constraints preservadas, previousSummary/prefixo e fallback
- [x] Verificar: `node --test tests/compaction.test.ts` → todos passam

### Tarefa 7: Smoke tests e benchmark A/B
**Arquivos:** criar `scripts/smoke.sh`, `scripts/benchmark.sh`, `docs/benchmark.md`, `tests/load.test.ts`; atualizar `README.md`
**Consome:** extensão completa das tarefas 1–6; modelo `opencode-go/deepseek-v4.1-flash`
**Produz:** relatório de benchmark com resultados das 3 tarefas; comandos reproduzíveis
- [x] Smoke: `pi --agent-dir /tmp/pi-code-test -e . -p "ping"` sem erro de carregamento; conferir tools/commands esperados via `pi --agent-dir ... list`/log de extensão
- [x] Criar 3 tarefas fixture em repo temporário: (a) corrigir bug com teste que falha, (b) adicionar validação + teste, (c) revisar/refatorar arquivo pequeno; rodar Pi sem harness e com harness e registrar sucesso de testes, arquivos tocados, turns/tokens
- [x] Documentar em `docs/benchmark.md` os resultados e limitações; se o harness piorar algum caso, registrar como decisão/erro no plano
- [x] Verificar: `bash scripts/smoke.sh` → exit 0; `node --test tests/*.test.ts` → todos passam; benchmark executado nas 3 tarefas com saída comparada

## Arquivos afetados
- `package.json` — manifesto do pacote Pi e scripts de teste/smoke
- `src/index.ts` — registra todos os hooks/tools/commands do harness
- `src/prompt.ts`, `resources/prompts/pi-code-system.md` — system prompt estilo pi-code adaptado ao Pi
- `src/constants.ts`, `src/*-core.ts` — constantes e lógica pura testável (files, tasks, plan, agents, action-guard, compaction)
- `src/reminders.ts` — contexto de sessão e recursos `.pi/`
- `src/file-state.ts`, `src/action-guard.ts` — estado de arquivos, read-before-edit e confirmações
- `src/tasks.ts`, `src/plan-mode.ts` — tasks e plan mode
- `src/skills.ts`, `src/agents.ts`, `src/background-bash.ts`, `src/deferred.ts` — skills, agentes, background e ativação do `tool_search`
- `src/compaction.ts` — compactação de 9 seções
- `skills/*/SKILL.md`, `prompts/` — recursos portados/adaptados
- `tests/*.test.ts` — testes unitários/smoke
- `scripts/smoke.sh`, `scripts/benchmark.sh`, `docs/benchmark.md`, `README.md` — validação e documentação

## Validação
- `node --test tests/*.test.ts` → todos os testes passam (prompt, reminders, file-state, action-guard, tasks, plan-mode, skills/agents, compaction)
- `bash scripts/smoke.sh` → extensão carrega em agent-dir limpo, registra tools/commands e `tool_search` encontra tools deferred, exit 0
- `bash scripts/benchmark.sh` → roda as 3 tarefas no fixture com e sem harness e gera `docs/benchmark.md` com resultados; não há regressão nos testes das tarefas

## Decisões
- 2026-12-20 — pacote próprio em `pi-code` — isola o experimento e não altera `agents-config` global
- 2026-12-20 — port amplo em uma entrega — escolha do usuário; recursos organizados em 7 tarefas verificáveis
- 2026-12-20 — manter nomes nativos Pi em minúsculo — compatível com skills/extensões existentes; prompts traduzidos
- 2026-12-20 — ativar `grep`, `find`, `ls` e `tool_search` além das defaults do Pi — o prompt/manual usa busca dedicada e tools deferred dependem do `tool_search`
- 2026-12-20 — benchmark A/B em 3 fixtures com `deepseek-v4.1-flash` — baseline e harness passaram em todos os testes; sem regressão, com custo de tempo levemente maior nas tarefas B/C; detalhes em `docs/benchmark.md`

## Erros
| Erro | Tentativa | Resolução |
|---|---|---|
| Nenhum erro de execução nos testes/smoke/benchmark | — | — |

## Riscos e rollback
- API de extensão/eventos divergir do Pi instalado → fixar validação em `--agent-dir` isolado e consultar tipos em `dist/index.d.ts`; rollback: remover `-e`/apagar pacote.
- Prompt grande ou tradução de nomes quebrar um modelo mais fraco → medir tokens no smoke/benchmark e manter prompt em variante editável; rollback: flag para desligar o prompt/trechos no `before_agent_start`.
- Hooks bloquearem fluxo existente (edit/write/bash) → manter guard e permitir bypass documentado (`--pi-code-harness-off`/comando toggle); rollback imediato via `/reload` e remoção do `-e`.
- Subagentes filhos herdarem extensão/agent-dir errado → testar spawn com `--no-extensions`/`--no-session` e caminho absoluto; rollback: desativar `agent` tool e usar o `subagent` existente.
- Cópia literal de prompts/skills de referência ter conteúdo específico de outra ferramenta (produto/limites) → adaptar/reescrever e marcar proveniência no README; não publicar o pacote.
- Compactação custom falhar → fallback para compactação padrão do Pi ao retornar `undefined`; teste de fallback.
- Rollback geral: apagar o diretório do pacote pi-code (exceto o diretório ignorado de referência) ou remover o pacote do agent-dir de teste; nada global é alterado.

## Fora de escopo
- Aparência/TUI de outra ferramenta; renomear tools nativas para PascalCase
- Features específicas de outros produtos (update-config, keybindings-help, extensões de navegador externas/Workflows cloud/Cowork/Design Sync)
- Publicar o pacote em npm; integrar ao `agents-config` global agora
- Reimplementar o núcleo nativo do Pi ou seus renderers de tool
