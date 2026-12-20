# pi-claude-harness

Harness estilo Claude Code para o Pi 1.10.0: system prompt operacional, lembretes dinâmicos, read-before-edit, guardrails de ações, tasks, plan mode, skills, subagentes, background bash, deferred tools, compactação em 9 seções e extensões integradas (`ask_user_question`, `web_fetch`, `browser_*`, `/cota`, `guard` e `subagents`).

## Uso

```bash
cd /home/marcos/Projetos/pi-claude

# dependências de runtime do web_fetch (gera node_modules local e package-lock.json)
npm install --omit=dev --no-audit --no-fund   # ou: make deps

# rodar o pacote completo (harness + extensões vendorizadas) em qualquer projeto
pi -e /home/marcos/Projetos/pi-claude

# ou instalar como pacote no seu agent dir
pi install /home/marcos/Projetos/pi-claude
```

Pelo Makefile (agent-dir isolado em `.pi/pi-isolated`, sem pacotes globais):

```bash
make deps
make pi PI_ARGS='-p "Responda apenas: ok" --no-session'
make models
make test
make smoke
make benchmark
```

Testes/smoke diretos:

```bash
node --test tests/*.test.ts pi/lib/*.test.ts pi/subagents/*.test.ts
bash scripts/smoke.sh
```

## Extensão Chrome (`browser/`)

O diretório `browser/` contém a fonte da extensão Chrome MV3 `browser-use` usada pelas tools `browser_*` do `browser-relay`. O repositório versiona só fonte/configs/lock; `browser/node_modules` e `browser/dist` ficam ignorados.

```bash
make browser-build
# gera browser/dist (manifest, icons, offscreen.html e assets)
```

No Chrome: abra `chrome://extensions`, ative o modo desenvolvedor, clique em **Carregar sem compactação** e selecione `browser/dist`. O relay do Pi escuta em `127.0.0.1` nas portas `8809`–`8812` (configurável por `PI_BROWSER_RELAY_PORT`); o carregamento das tools não bloqueia o Pi se o Chrome/relay não estiverem conectados.

## Recursos

- **Prompt/contrato** (`resources/prompts/claude-system.md` + `src/prompt.ts`): identidade, segurança, tarefas, ações com cuidado, manuais das tools nativas (`read`/`bash`/`edit`/`write`/`grep`/`find`/`ls`) e das integradas (`subagent`, `subagent_message`, `subagents_list`, `ask_question`, `ask_user_question`, `web_fetch`, `browser_*`), comunicação e contexto.
- **Lembretes** (`src/reminders.ts`): ambiente, git status/commits, data, atribuição, modelo, tools deferred, perfis de subagente e `.claude/rules/*.md` (atualizados a cada turno, listando só tools/perfis registrados); recursos `.claude/skills` e `.claude/commands` via `resources_discover`.
- **Estado de arquivos** (`src/file-state.ts`): bloqueia `edit` sem `read`, detecta arquivo modificado depois da leitura (hash SHA-256) e persiste o estado em entries `claude-harness.file-state`.
- **Guardrails** (`src/action-guard.ts` + `pi/extensions/guard.ts`): o `action-guard` pede confirmação amigável via UI em português (mostra o trecho detectado, uma explicação em linguagem simples e o comando completo limitado) para comandos destrutivos/externos (`git push`, `git reset --hard`, `rm -rf`, `curl|sh`, `DROP TABLE` etc.) em `bash`, `powershell` e `bash_background`, e bloqueia sem UI; o `guard` (carregado antes do harness no manifesto) aplica bloqueios rígidos (`sudo`, `rm -rf /`, `git reset --hard`, `.env`/`.ssh` etc.) com `/guard`, `--guard-disabled` e motivos em inglês para o modelo.
- **Tasks** (`src/tasks.ts`): tools deferred `task_create/task_update/task_get/task_list` + `/tasks`, persistidas em `claude-harness.tasks`.
- **Plan mode** (`src/plan-mode.ts`): tools deferred `enter_plan_mode`/`exit_plan_mode`, `/plan`, modo read-only (sem edit/write; bash/bash_background allowlist estrita; apenas subagentes `Explore`/`Plan`) e aprovação via UI (ou `--claude-plan-auto-approve` em automação); restaura tools ao sair e ao navegar em `session_tree`.
- **Skills e subagentes unificados** (`src/skills.ts`, `pi/subagents/index.ts`, `pi/agents/*.md`): tool `skill` lê o `SKILL.md` descoberto; o sistema de subagentes é a extensão `pi/subagents` com perfis em `pi/agents/`: `Explore` e `Plan` (read-only), `general-purpose` (codificação; pode delegar para `Explore`/`Plan`) e `fork` (`session-mode: fork`, herda o contexto da conversa). O modelo usa `subagent`, `subagent_message` e `subagents_list`; dentro de subagentes existe `ask_question` para falar com o orquestrador. A tool própria `agent` foi removida.
- **Background bash** (`src/background-bash.ts`): tool deferred `bash_background` com timeout, saída truncada e notificação `<task-notification>`.
- **Deferred tools** (`src/deferred.ts`): ativa `grep`/`find`/`ls` e `tool_search` do Pi; tools secundárias são descobertas por `tool_search`.
- **Compactação** (`src/compaction.ts`): substitui a compactação padrão por um resumo em 9 seções preservando constraints de segurança, resumo anterior, prefixo de turno dividido e instruções de `/compact`; em erro/abort cai na compactação padrão do Pi.
- **Skills/prompts adaptados** em `skills/` e `prompts/` (`code-review`, `simplify`, `verify`, `dataviz`, `plan`, `review`, `verify`).

### Extensões vendorizadas

- **`ask_user_question`** (`pi/extensions/ask-user-question.ts`): pergunta única ao usuário com opções, multiselect e texto livre.
- **`web_fetch`** (`pi/extensions/web-fetch.ts`): busca uma URL e extrai conteúdo legível em markdown (HTML via Readability/Turndown, PDF via `unpdf`, texto puro e fallback Jina Reader).
- **`browser-relay` / `browser_*`** (`pi/extensions/browser-relay.ts` + `browser/`): ponte com a extensão Chrome MV3; navegação, leitura de página, formulários, screenshots, console/network e exportação de GIF.
- **`quota` / `/cota`** (`pi/extensions/quota.ts` + `pi/lib/quota.ts`): cota do GitHub Copilot e do OpenCode Go no rodapé/painel; em sessões headless (`-p`, benchmark, subagentes) não consulta a rede no startup, só sob demanda via `/cota`.
- **`guard`** (`pi/extensions/guard.ts` + `pi/lib/guard-rules.ts`): regras puras de bloqueio de comandos/caminhos perigosos, com toggle de sessão.
- **`subagents`** (`pi/subagents/**`): sessões de subagente, mailbox, `ask_question`, model picker, status e carregamento explícito de `guard`/`web_fetch` nos filhos (`--no-extensions`), com `LICENSE` preservada.

## Dependências

- Raiz (`package.json`): `@mozilla/readability`, `linkedom`, `turndown` e `unpdf` (runtime do `web_fetch`); `package-lock.json` versionado e `node_modules/` local ignorado. `@earendil-works/pi-ai`, `@earendil-works/pi-coding-agent` e `typebox` ficam em `peerDependencies` (fornecidos pelo Pi).
- `browser/` (`browser/package.json`): dependências próprias da extensão/Vite; instaladas apenas no `make browser-build`.

## Proveniência e limites

- Prompts e comportamentos foram adaptados das capturas e docs extraídos do Claude Code 2.1.353 em `claude-code/analysis/`, traduzidos para os nomes/ferramentas do Pi (não é uma cópia do binário nem do TUI).
- As extensões vendorizadas vieram do repositório local `agents-config` (`pi/extensions`, `pi/lib`, `pi/subagents`, `pi/agents` e `browser/`): `ask-user-question` e `web-fetch` são ports MIT de `amosblomqvist/pi-config`, `subagents` é port MIT de `amosblomqvist/pi-interactive-subagents` (ver `pi/subagents/LICENSE`). A superfície voltada ao modelo (descrições, `promptSnippet`, guidelines e manuais) foi adaptada para inglês/padrão Claude Code; comandos, UI e mensagens humanas continuam em português.
- Nomes das tools nativas permanecem em minúsculo (`read`, `bash`, ...); funcionalidades específicas do produto Claude Code (update-config, keybindings, Workflows cloud) ficam fora.
- Ficaram fora do escopo: copiar skills/prompts/prompt-snippets do `agents-config` (o pacote usa `skills/` e `prompts/` próprios), versionar `browser/node_modules`/`browser/dist` e alterar o pacote global `agents-config`.
