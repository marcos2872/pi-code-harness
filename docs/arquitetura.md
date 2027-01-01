# Arquitetura do pi-code-harness

O `pi-code-harness` é um **pacote Pi** (`keywords: ["pi-package"]`) carregado por `pi -e "$PWD"` ou `pi install "$PWD"`. Ele reúne o harness principal (`src/`) e extensões vendorizadas (`pi/`), mais recursos de projeto (`skills/`, `prompts/`) e a extensão Chrome (`browser/`). Não há fork do binário do Pi nem alteração do diretório global `~/.pi/agent`.

## Visão geral

```text
pi (host Pi 1.10+)
└── pacote pi-code-harness (package.json → pi manifest)
    ├── pi/extensions/guard.ts          bloqueios rígidos (carregado primeiro)
    ├── src/index.ts                    núcleo do harness pi-code
    ├── pi/extensions/ask-user-question.ts
    ├── pi/extensions/quota.ts          /cota
    ├── pi/extensions/browser-relay.ts  ponte browser_* ↔ Chrome MV3
    ├── pi/extensions/web-fetch.ts      web_fetch
    └── pi/subagents/index.ts           subagentes, perfis e mailbox
    ├── skills/                         SKILL.md do pacote (expostas via tool skill)
    └── prompts/                        templates de prompt (/review, /verify, /plan*)
```

\* `prompts/plan.md` existe, mas o comando `/plan` da extensão tem precedência (ver [Ferramentas e comandos](ferramentas.md#comandos)).

## Estrutura do repositório

| Caminho | Conteúdo |
|---|---|
| `src/` | Núcleo do harness: prompt, lembretes, estado de arquivos, guardrails, tasks, plan mode, skills, background bash, deferred tools e compactação. |
| `resources/prompts/pi-code-system.md` | Template do system prompt e manuais das tools voltados ao modelo (inglês). |
| `pi/extensions/` | Extensões vendorizadas: `guard.ts`, `ask-user-question.ts`, `quota.ts`, `browser-relay.ts`, `web-fetch.ts`. |
| `pi/lib/` | Lógica pura e testes das extensões vendorizadas: `guard-rules.ts`, `quota.ts` e respectivos `.test.ts`. |
| `pi/subagents/` | Extensão de subagentes, helpers, `LICENSE`, testes e `tools/safe-bash.ts`. |
| `pi/agents/` | Perfis unificados do subagente: `Explore.md`, `Plan.md`, `general-purpose.md`, `fork.md`. |
| `browser/` | Fonte da extensão Chrome MV3 `browser-use` (Vite/TypeScript) e scripts de build; `node_modules`/`dist` ignorados. |
| `skills/` | 4 skills do pacote: `code-review`, `dataviz`, `simplify`, `verify`. |
| `prompts/` | Templates de prompt: `plan.md`, `review.md`, `verify.md`. |
| `tests/` | Testes unitários e de carregamento (`node --test`). |
| `scripts/` | `smoke.sh` (testes + carregamento isolado), `benchmark.sh` (A/B em fixtures) e `sync.sh` (registro no Pi em modo cópia ou clone local; instala/atualiza também ai-memory, ponytail e pi-web-access oficiais). |
| `docs/` | Esta documentação e `benchmark.md`. |
| `Makefile` | Atalhos de dependências, agente isolado, testes, smoke, benchmark e build do browser. |
| `.pi/plans/` | Planos históricos de implementação do harness e da integração das extensões. |

## Carregamento e ordem das extensões

O manifesto em `package.json` (`pi.extensions`) define a ordem de carga:

1. `./pi/extensions/guard.ts`
2. `./src/index.ts`
3. `./pi/extensions/ask-user-question.ts`
4. `./pi/extensions/quota.ts`
5. `./pi/extensions/browser-relay.ts`
6. `./pi/extensions/web-fetch.ts`
7. `./pi/subagents/index.ts`

`guard.ts` vem antes do harness porque seus bloqueios rígidos precedem a camada de confirmação do `action-guard`. O `guard` e o `action-guard` registram hooks `tool_call` independentes; o `guard` bloqueia o que está nas regras rígidas (ex.: `sudo`, `rm -rf /`, `git reset --hard`, `.env`) e o `action-guard` confirma ações potencialmente destrutivas que passam por elas.

O pacote também expõe `skills/` e `prompts/` no manifesto (`pi.skills`, `pi.prompts`).

## Ciclo de vida e eventos usados

| Evento Pi | Quem escuta | O que acontece |
|---|---|---|
| `session_start` | `reminders`, `file-state`, `action-guard`, `tasks`, `plan-mode`, `deferred`, `quota`, `browser-relay`, `subagents`, `background-shells-ui` | Restaura estado persistido em entries da sessão; ativa `grep`/`find`/`ls`/`tool_search`/`codemode`; monta o contexto de sessão; inicia o relay do browser; com UI, inicia a consulta periódica de quotas e liga o widget dos shells em segundo plano. |
| `session_tree` | `file-state`, `action-guard`, `tasks`, `plan-mode` | Reconstrói o estado a partir do branch atual (troca de branch/árvore de sessão). |
| `before_agent_start` | `reminders`, `plan-mode`, `index`, `skills`, `deferred` | Injeta `sections.pi_code_context`; injeta/remove `sections.plan_mode`; monta `options.customPrompt` com o template + snippets/guidelines das tools ativas; captura a lista de skills; garante tools ativas. |
| `tool_call` | `guard`, `file-state`, `plan-mode`, `action-guard`, `subagent-done` (filhos) | Aplica bloqueios rígidos, read-before-edit, restrições de plan mode e confirmação/bloqueio de ações de risco; registra atividade no filho. |
| `tool_result` | `file-state`, `subagent-done` (filhos) | Registra hash de `read`/`edit`/`write` bem-sucedidos; registra resultado de tools para status do filho. |
| `session_before_compact` | `compaction` | Substitui a compactação padrão por um resumo em 9 seções; retorna `undefined` em erro/abort para o fallback nativo. |
| `resources_discover` | `reminders` | Registra `.pi/skills` e `.pi/prompts` do projeto quando existem. |
| `session_shutdown` | `quota`, `subagent-done` (filhos), `mailbox` (filhos), `background-shells-ui` | Limpa timers, watchdogs e o widget de shells em segundo plano. |

## Módulos do núcleo (`src/`)

### `index.ts`
Registra na ordem: reminders, file-state, action-guard, tasks, plan-mode, skills, background-bash, deferred e compaction. Em `before_agent_start`, substitui `systemPromptOptions.customPrompt` pelo prompt montado em `prompt.ts` com as tools visíveis/ativas e guidelines.

### `prompt.ts` e `resources/prompts/pi-code-system.md`
- Carrega o template de `resources/prompts/pi-code-system.md`.
- `buildPiCodePrompt(options)` substitui `{{TOOLS}}` pela lista de tools (snippet ou só o nome) e uma seção `Guidelines:` com guidelines deduplicadas.
- `toolsFromSystemPromptOptions` respeita `selectedTools`/`hiddenTools`/`toolSnippets` do Pi.
- O template contém as seções: **System**, **Doing tasks**, **Executing actions with care**, **Using your tools**, **Tool manuals**, **Tone and style**, **Text output**, **Context management** e **Available tools**.
- Manuais incluídos: `bash`, `read`, `edit`, `write`, `grep`/`find`/`ls`, `task_*`, `enter_plan_mode`/`exit_plan_mode`, `skill`, `subagent`, `subagent_message`, `subagents_list`, `ask_question`, `ask_user_question`, `web_fetch`, `browser tools`, `bash_background`, `codemode` e `web_search`.
- A superfície voltada ao modelo é em inglês, prescritiva, com restrições de uso e verificação; UI, comandos e mensagens humanas ficam em português.

### `reminders.ts`
- `discoverRuleFiles(cwd)` varre recursivamente `.pi/rules/**/*.md` e devolve `{ path, content }` ordenado por caminho.
- `buildSessionReminders(input)` monta blocos `<system-reminder>`:
  - ambiente (cwd, se é repositório Git, platform/shell/OS, modelo);
  - `# gitStatus` (branch atual, main, status e últimos 5 commits);
  - tools deferred disponíveis via `tool_search` ou scripts `codemode`;
  - perfis de subagente disponíveis;
  - regras de projeto `.pi/rules` (`# Project rules (.pi/rules)`, paths relativos);
  - data atual (`Today's date is ...`);
  - atribuição de commits/PRs (`Co-Authored-By: ...`, `Generated with Pi`).
- O texto é cacheado e recalculado no início da sessão e antes de cada turno; é injetado em `systemPromptOptions.sections.pi_code_context` sem duplicação.
- `resources_discover` devolve `.pi/skills` (skillPaths) e `.pi/prompts` (promptPaths) quando existirem.

### `constants.ts`
Define `DEFERRED_TOOL_NAMES` (`task_create`, `task_update`, `task_get`, `task_list`, `enter_plan_mode`, `exit_plan_mode`, `bash_background`) e `AGENT_TYPE_SUMMARIES` dos 4 perfis unificados (`Explore`, `Plan`, `general-purpose`, `fork`).

### `file-state.ts` e `file-state-core.ts`
- `FileStateTracker` mantém `Map<pathAbsoluto, { hash, readAt }>` com hash SHA-256 do conteúdo.
- `normalizeToolPath` remove `@` inicial e resolve relativo contra `cwd`.
- `checkEdit`: bloqueia se o arquivo nunca foi lido (`File has not been read yet...`) ou se mudou depois da leitura (`File has been modified since it was last read...`).
- `checkWrite`: permite arquivo novo; para sobrescrita exige leitura prévia/atual.
- `tool_result` registra `read`, `edit` e `write` bem-sucedidos (`isError` falso) e persiste o snapshot no entry `pi-code.file-state`.
- Restauração em `session_start` e `session_tree`; state em memória é substituído pelo snapshot do branch.

### `action-guard.ts` e `action-guard-core.ts`
- `classifyAction(command)` percorre regras de risco e retorna `{ action: "confirm", reason, snippet }` ou `allow`; `snippet` é o segmento de comando em volta do match (limitado a 220 chars).
- Regras: `git push` forçado (`-f`/`--force`/`--force-with-lease`/refspec `+`) e `git pull` forçado, `git reset --hard`, `git clean -f`, `rm` recursivo/forçado fora de pastas temporárias (`/tmp`, `/var/tmp`, `$TMPDIR`, `mktemp`), `chmod`/`chown`/`chgrp` recursivo, `killall`/`pkill`/`kill -9`, `systemctl start|stop|restart|enable|disable`, `npm|pnpm|yarn publish`, `gh pr merge`/`gh release create|delete`, `curl|wget` piped a shell, `DROP TABLE|DATABASE|SCHEMA`/`TRUNCATE TABLE`.
- Aplica em `bash`, `powershell` e `bash_background`.
- Com UI: diálogo `ctx.ui.select` com título/explicação em português e 4 opções (`Sim, executar agora`, `Não`, `Sim, e não perguntar mais nesta sessão`, `Sim, e não perguntar mais neste projeto`).
- Sem UI: bloqueia com motivo em inglês, salvo se já houver opt-out de sessão/projeto.
- Sessão: flag em memória + entry `pi-code.action-guard` (`{ skipConfirmation: true }`), restaurada em `session_start`/`session_tree`.
- Projeto: grava/atualiza `.pi/action-guard.json` com `{ "skipConfirmation": true }` preservando outras chaves; leitura tolerante a JSON inválido (volta a perguntar).

### `tasks.ts` e `tasks-core.ts`
- `TaskStore`: id incremental, status `pending | in_progress | completed | cancelled`, `subject`, `description`, `activeForm` opcional.
- Tools com exposição `codemode` e saída estruturada (`{ task }`/`{ tasks }`): `task_create`, `task_update`, `task_get`, `task_list`.
- Comando `/tasks` mostra o quadro no formato textual (`✓` para concluídas, `○` para restantes).
- Persistência no entry `pi-code.tasks` (`{ nextId, tasks }`), restaurada em `session_start`/`session_tree`.

### `plan-mode.ts` e `plan-mode-core.ts`
- Estado em memória + entry `pi-code.plan-mode` (`{ enabled, plan, toolsBefore? }`), restaurado em `session_start`/`session_tree`.
- Flag `--pi-code-plan-auto-approve` libera `exit_plan_mode` sem UI (negar sem UI caso contrário).
- Comando `/plan [on|off]` alterna; tools deferred `enter_plan_mode` e `exit_plan_mode({ plan })`.
- Ao entrar: guarda tools ativas e remove `edit`/`write` do toolset ativo; injeta `sections.plan_mode` no prompt; status `plan-mode` = `⏸ plan`.
- Enquanto ativo: bloqueia `edit`/`write`; bloqueia `subagent` cujo `agent` não seja `Explore`/`Plan`; permite `bash`/`bash_background` só se `isSafePlanCommand` aceitar (allowlist estrita de leitura/inspeção).
- `isSafePlanCommand`: rejeita separadores/redirecionamentos/`$()` e comandos mutantes; allowlist inclui leitura (`cat`, `head`, `tail`, `less`, `more`, `grep`, `rg`, `find`, `fd`, `ls`, `tree`, `pwd`, `echo`, `printf`, `wc`, `sort`, `uniq`, `diff`, `file`, `stat`, `du`, `df`, `which`, `whereis`, `type`, `env`, `printenv`, `uname`, `whoami`, `id`, `date`, `cal`, `uptime`, `ps`, `free`, `jq`, `bat`, `eza`), `git` somente `status|log|diff|show|ls-files|rev-parse|describe`/`branch` listagem/`remote -v`, `npm` de consulta (`list|ls|view|info|search|outdated|audit`) e `node|python --version`.

### `skills.ts`
- Em `before_agent_start` guarda as skills descobertas em `systemPromptOptions.skills`.
- Tool `skill({ skill, args? })`: procura pelo nome exato, retorna `Base directory for this skill: ...` + conteúdo do `SKILL.md` + bloco opcional `Arguments for this skill invocation: ...`; lança `Unknown skill` listando as disponíveis.

### `background-bash.ts`, `background-shells.ts` e `background-shells-ui.ts`
- Tool `bash_background({ command, timeout?, description? })` com exposição `codemode` e saída estruturada `{ id, command }`; timeout em segundos (default 600, mínimo 1, máximo 7200).
- Executa `bash -lc` em processo detached (kill do grupo em timeout ou parada manual: SIGTERM e SIGKILL após 2s), captura stdout/stderr (limite de buffer 200k chars), guarda os últimos 8000 chars no resultado e transmite cada chunk ao store em tempo real.
- `BackgroundShellStore` (global por processo para sobreviver a `/reload`) mantém shells em paralelo por `id`, saída até 200k por shell, histórico das últimas 20 concluídas e callbacks de parada; status possíveis: `running`, `completed`, `failed`, `timed_out` e `stopped`.
- UI: widget acima do editor com a contagem de shells rodando (clique abre o painel no modo fullscreen), comando `/bg`, atalho `Ctrl+Alt+B` e painel overlay com lista de shells, logs ao vivo com follow/scroll e `k` para parar o shell selecionado; `Esc` fecha e devolve o foco ao editor.
- Devolve imediatamente `Started background command #bg-...` com orientação para não fazer polling.
- Ao terminar, envia mensagem `customType: "pi-code.bash-background"` com `<task-notification>` (id, status, exit-code, command, output), `display: true`, `triggerTurn: true`, `deliverAs: "followUp"`.

### `deferred.ts`
- Garante em `session_start` e `before_agent_start` que `grep`, `find`, `ls`, `tool_search` e `codemode` estão no conjunto de tools ativas (quando registrados pelo Pi).
- `task_*` e `bash_background` usam `exposure: "codemode"` (chamáveis por scripts e carregáveis por `tool_search`); `enter_plan_mode`/`exit_plan_mode` seguem `exposure: "deferred"` via `tool_search` (ver `constants.ts`). O Code Mode é a extensão embutida do Pi (`@earendil-works/pi-codemode`), também usada pelas tools MCP (`exposure: "codemode"` por padrão).

### `compaction.ts` e `compaction-core.ts`
- `buildCompactionPrompt`: prompt de resumo com 9 seções (Primary Request and Intent, Key Technical Concepts, Files and Code Sections, Errors and fixes, Problem Solving, All User Messages, Pending Tasks, Current Work, Optional Next Step), preservando constraints de segurança verbatim, resumo anterior (`previousSummary`), prefixo de turno dividido (`turnPrefixMessages`) e instruções customizadas.
- `compactWithPiCodePrompt`: monta a conversa com `serializeConversation`/`convertToLlm`, chama `ctx.modelRegistry.complete` (mesmo modelo da sessão, `maxTokens: 8192`, cache off) e devolve `compaction` com `summary`, `firstKeptEntryId`, `tokensBefore`, `usage`; em erro/aborto ou resumo vazio devolve `undefined` para a compactação padrão do Pi.
- Hook `session_before_compact` chama a função em `src/compaction.ts`.

## Extensões vendorizadas

Detalhes completos em [Extensões e browser](extensoes.md).

- **`pi/extensions/guard.ts`** + `pi/lib/guard-rules.ts`: bloqueios rígidos de shell e caminhos de credenciais; `/guard [on|off]`; `--guard-disabled`.
- **`pi/extensions/ask-user-question.ts`**: tool `ask_user_question` com resposta textual, seleção única/múltipla e opção `Other`.
- **`pi/extensions/quota.ts`** + `pi/lib/quota.ts`: `/cota`, status no rodapé/painel para Copilot e OpenCode Go; em headless não consulta rede no startup.
- **`pi/extensions/browser-relay.ts`** + `browser/`: relay WebSocket/HTTP local e extensão Chrome MV3 que executa as tools `browser_*`.
- **`pi/extensions/web-fetch.ts`**: leitura de URLs (HTML/PDF/texto) em markdown; dependências npm no `package.json`.
- **`pi/subagents/**`** + `pi/agents/*.md`: sistema único de subagentes; perfis unificados, mailbox, `ask_question`, model picker, status e `safe_bash`. Painel `panel.ts`/`panel-core.ts` lê o transcript incremental do JSONL, acompanha atividade, envia mensagem pelo inbox e para o processo (process group em `surface.ts`). `tmux.ts` adiciona o backend nativo: cada filho Pi roda interativo (`pi --session`, sem `--print`) num pane tmux dedicado (`remain-on-exit`), com chat aberto por `display-popup`/janela de terminal e fallback para `pi --print` quando tmux/TUI não estão disponíveis.

### Sandbox dos subagentes
Filhos são processes `pi --print` iniciados com `--no-extensions` + `--tools` allowlist + `-e` explícito apenas das extensões necessárias (`subagent-done.ts`, `mailbox.ts`, `guard.ts`, e `subagents/index.ts`/`web-fetch.ts`/`safe-bash.ts` conforme o perfil). O perfil controla tools, prompt, sessão (`standalone`/`lineage-only`/`fork`), auto-exit, modelo e permissão de delegação (`subagent_agents` → `PI_SUBAGENT_ALLOWED`). O filho recebe identidade em `--append-system-prompt` (ou `--system-prompt` com `system-prompt: replace`). Quando o cwd do filho é o mesmo da sessão pai, o loadout herda a decisão de project trust (`ctx.isProjectTrusted()`) e a replica com `--approve`/`--no-approve`, evitando pedir trust de novo; cwd diferente deixa o Pi resolver pelo `trust.json` do agent dir.

## Persistência de sessão

Entries customizadas gravadas com `pi.appendEntry` (namespace `pi-code.*`):

| `customType` | Dados | Restaurado em | Uso |
|---|---|---|---|
| `pi-code.file-state` | `{ files: { [pathAbsoluto]: { hash, readAt } } }` | `session_start`, `session_tree` | Read-before-edit e detecção de mudança externa. |
| `pi-code.tasks` | `{ nextId, tasks: TaskItem[] }` | `session_start`, `session_tree` | Task tracker. |
| `pi-code.plan-mode` | `{ enabled, plan, toolsBefore? }` | `session_start`, `session_tree` | Estado do plan mode e toolset anterior. |
| `pi-code.action-guard` | `{ skipConfirmation: true }` | `session_start`, `session_tree` | Opt-out de confirmações do action-guard nesta sessão. |
| `pi-code.bash-background` | Mensagem `<task-notification>` | — (mensagem de notificação) | Notificação de conclusão de comando em background. |
| `subagent_result` | Mensagem com detalhes do subagente | — (mensagem de notificação) | Resultado entregue pelo watcher de subagentes. |

O opt-out por projeto fica fora da sessão em `.pi/action-guard.json` (ver [Configuração](configuracao.md)).

## Dados de runtime do browser e subagentes

- O relay do browser grava token/porta em `relay.json` dentro de `$XDG_RUNTIME_DIR/pi-browser` (ou `$XDG_CACHE_HOME/pi-browser` / `~/.cache/pi-browser`), com permissões `0600`; screenshots ficam em `.../pi-browser/capturas`; o workspace da extensão usa `~/.pi-browser`. O Chrome carrega a extensão de `browser/dist` (não versionado).
- Subagentes gravam artefatos por sessão em `<sessionDir>/artifacts/<session-id>/` (scripts de launch, prompts de sistema, arquivos de contexto e atividade) e usam arquivos de sessão próprios em `<sessionDir>`; o `sessionDir`/`agentDir` derivam de `--agent-dir`/`PI_CODING_AGENT_DIR`.

## Testes e validação

- `tests/*.test.ts`: prompt, reminders, action-guard, file-state, tasks, plan-mode, compaction, skills/agents, unified-agents e load (carregamento real do pacote em agent-dir isolado).
- `pi/lib/*.test.ts`: `guard-rules.test.ts`, `guard-toggle.test.ts`, `quota.test.ts`.
- `pi/subagents/config.test.ts`: `resolveAgentModel`, `readConfig`/`writeConfig`, `filterModels`.
- `pi/subagents/panel-core.test.ts` e `panel.test.ts`: leitura incremental do JSONL/formatacão e painel (lista, transcript, composer, stop, histórico, Claude). `surface.test.ts` cobre `stopSurface`/grupo de processos.
- `scripts/smoke.sh`: roda todos os testes e `pi --agent-dir <tmp> -e "$ROOT" --help`, verificando a flag `--pi-code-plan-auto-approve` e ausência de erros de carregamento.
- `scripts/benchmark.sh`: compara Pi padrão vs pacote `pi-code` em 3 fixtures; grava `docs/benchmark.md`.
- Comandos de desenvolvimento e Makefile: [Desenvolvimento](desenvolvimento.md).

## Proveniência, exceções e limites

- Prompts e comportamentos são adaptados de material de referência capturado localmente (diretório ignorado); não são cópia do binário nem de TUI de terceiros.
- Extensões vendorizadas vieram do repositório local `agents-config`; `ask-user-question` e `web-fetch` são ports MIT de `amosblomqvist/pi-config`; `subagents` é port MIT de `amosblomqvist/pi-interactive-subagents` (`pi/subagents/LICENSE`); `browser/` é a extensão Chrome MV3 local. O pacote externo `pi-web-access` (MIT, `web_search`/`fetch_content`/`source_check`) é instalado/atualizado pelo sync, não vendorizado.
- Exceções funcionais que mantêm o nome `claude`: o backend opcional `cli: "claude"` no `pi/subagents` (`PI_CLAUDE_SENTINEL`, `claudeSessionId`, status source `"claude"`) e o arquivo `CLAUDE.md` reconhecido nativamente pelo Pi como contexto; o `.gitignore` mantém `claude-code/` para o diretório local de capturas (327 MB, não versionado).
- O harness não é sandbox de segurança: `guard`/`action-guard`/plan mode são guardrails de conveniência; a proteção real exige usuário/container restrito.
