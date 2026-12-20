# pi-claude-harness

Harness estilo Claude Code para o Pi 1.10.0: system prompt operacional, lembretes dinâmicos, read-before-edit, guardrails de ações, tasks, plan mode, skills, agentes/subagentes, background bash, deferred tools e compactação em 9 seções.

## Uso

```bash
# rodar com o harness em um projeto qualquer
pi -e /home/marcos/Projetos/pi-claude/src/index.ts

# ou instalar como pacote no seu agent dir
pi install /home/marcos/Projetos/pi-claude
```

Testes/smoke:

```bash
cd /home/marcos/Projetos/pi-claude
node --test tests/*.test.ts
bash scripts/smoke.sh
```

## Recursos

- **Prompt/contrato** (`resources/prompts/claude-system.md` + `src/prompt.ts`): identidade, segurança, tarefas, ações com cuidado, manuais das tools nativas (`read`/`bash`/`edit`/`write`/`grep`/`find`/`ls`), comunicação e contexto.
- **Lembretes** (`src/reminders.ts`): ambiente, git status/commits, data, atribuição, modelo, tools deferred, agentes e `.claude/rules/*.md` (atualizados a cada turno, listando só tools/agentes registrados); recursos `.claude/skills` e `.claude/commands` via `resources_discover`.
- **Estado de arquivos** (`src/file-state.ts`): bloqueia `edit` sem `read`, detecta arquivo modificado depois da leitura (hash SHA-256) e persiste o estado em entries `claude-harness.file-state`.
- **Guardrails** (`src/action-guard.ts`): confirma via UI (ou bloqueia sem UI) comandos destrutivos/externos (git push/reset, rm recursivo/forçado, chmod/chown recursivo, publish, curl|sh, DROP etc.) em `bash`, `powershell` e `bash_background`; o `guard` global continua valendo.
- **Tasks** (`src/tasks.ts`): tools deferred `task_create/task_update/task_get/task_list` + `/tasks`, persistidas em `claude-harness.tasks`.
- **Plan mode** (`src/plan-mode.ts`): tools deferred `enter_plan_mode`/`exit_plan_mode`, `/plan`, modo read-only (sem edit/write; bash/bash_background allowlist estrita; apenas agentes `Explore`/`Plan`) e aprovação via UI (ou `--claude-plan-auto-approve` em automação); restaura tools ao sair e ao navegar em `session_tree`.
- **Skills/agentes** (`src/skills.ts`, `src/agents.ts`): tool `skill` lê o `SKILL.md` descoberto; tool `agent` com perfis `Explore`, `Plan`, `general-purpose` e `fork` (via `--fork` quando há sessão; sem sessão falha explicitamente), herda modelo/thinking da sessão, foreground/background e notificação.
- **Background bash** (`src/background-bash.ts`): tool deferred `bash_background` com timeout, saída truncada e notificação `<task-notification>`.
- **Deferred tools** (`src/deferred.ts`): ativa `grep`/`find`/`ls` e `tool_search` do Pi; tools secundárias são descobertas por `tool_search`.
- **Compactação** (`src/compaction.ts`): substitui a compactação padrão por um resumo em 9 seções preservando constraints de segurança, resumo anterior, prefixo de turno dividido e instruções de `/compact`; em erro/abort cai na compactação padrão do Pi.
- **Skills/prompts adaptados** em `skills/` e `prompts/` (`code-review`, `simplify`, `verify`, `dataviz`, `plan`, `review`, `verify`).

## Proveniência e limites

- Prompts e comportamentos foram adaptados das capturas e docs extraídos do Claude Code 2.1.353 em `claude-code/analysis/`, traduzidos para os nomes/ferramentas do Pi (não é uma cópia do binário nem do TUI).
- Nomes das tools nativas permanecem em minúsculo (`read`, `bash`, ...); funcionalidades específicas do produto Claude Code (update-config, keybindings, Claude in Chrome, Workflows cloud) ficam fora.
- Recursos que dependem de pacotes globais do seu Pi (`web_fetch`, `ask_user_question`, `guard`, subagents) continuam sendo carregados pelo Pi quando instalados; o harness não os substitui.
