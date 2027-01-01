# Configuração e estado

Tudo que o harness lê ou grava em disco, por escopo.

## Diretórios e arquivos

### Agent dir do Pi

Resolvido por `--agent-dir`, `PI_CODING_AGENT_DIR` ou `~/.pi/agent`:

| Caminho | Uso |
|---|---|
| `<agent-dir>/auth.json` | Credenciais do Pi; o `quota` lê `github-copilot.refresh`/`access` e `opencode-go.key`. |
| `<agent-dir>/settings.json` | Settings do Pi (provider/modelo default, packages etc.). |
| `<agent-dir>/models-store.json` | Catálogo de modelos do Pi. |
| `<agent-dir>/subagents.json` | Override global de modelo por subagente (`{ "models": { ... } }`). |
| `<agent-dir>/transcribe.json` | Chave da API do OpenRouter para `/transcribe` (`{ "apiKey": "..." }`, `0600`). `OPENROUTER_API_KEY` do ambiente é fallback. |
| `<agent-dir>/agents/*.md` | Perfis globais de subagente (sobrescrevem os empacotados pelo nome). |
| `<agent-dir>/extensions/ai-memory-pi.ts` | Extensão gerada pelo `ai-memory setup --agent pi` (instalada/atualizada pelo `make sync`/`make sync-local`). |
| `<agent-dir>/git/github.com/DietrichGebert/ponytail` | Clone do pacote oficial do ponytail instalado/atualizado pelo `make sync`/`make sync-local` via `pi install`/`pi update`; a entrada npm legada (`npm:@dietrichgebert/ponytail`) é removida para evitar duplicação. |
| `<agent-dir>/npm/node_modules/pi-web-access/dist` | Extensão do pacote `npm:pi-web-access` instalado/atualizado pelo `make sync`/`make sync-local`; fornece `web_search`, `fetch_content` e `source_check` (inclusive para subagentes via `getToolExtensionPath`). |

### Projeto (`.pi/` na raiz do projeto)

| Caminho | Uso |
|---|---|
| `.pi/rules/**/*.md` | Regras de projeto injetadas no prompt (recursivo; lidas por `src/reminders.ts`). |
| `.pi/skills/**/SKILL.md` | Skills do projeto (expostas via `resources_discover`/tool `skill`). |
| `.pi/prompts/*.md` | Templates de prompt do projeto (viram comandos slash do Pi). |
| `.pi/agents/*.md` | Perfis de subagente do projeto (sobrescrevem global e empacotados). |
| `.pi/subagents.json` | Override local de modelo por subagente. |
| `.pi/action-guard.json` | Opt-out de confirmações do `action-guard` neste projeto. |
| `.pi/pi-isolated/` | Agent dir isolado criado pelo `Makefile` (`make iso`/`make pi`); ignorado no Git. |

> O harness usa `.pi/` como diretório de configuração de projeto. Não há fallback para `.claude/`.

### Pacote e build

| Caminho | Uso |
|---|---|
| `config.json` (raiz do pacote) | Opcional para o widget de status dos subagentes: `{"status":{"enabled":true|false}}`. Ausente = habilitado. Só `status.enabled` é aceito; JSON inválido/chave extra lança erro no carregamento do `subagents`. |
| `node_modules/` | Dependências npm do `web_fetch` (geradas por `npm install --omit=dev`); ignorado. |
| `browser/node_modules/`, `browser/dist/` | Dependências e build da extensão Chrome; ignorados. |

### Runtime de browser/subagentes

| Caminho | Uso |
|---|---|
| `$XDG_RUNTIME_DIR/pi-browser/relay.json` (ou `$XDG_CACHE_HOME/pi-browser/relay.json`, ou `~/.cache/pi-browser/relay.json`) | Token e porta do relay (`0600`, dono atual). |
| `$XDG_CACHE_HOME/pi-browser/capturas` (ou `~/.cache/pi-browser/capturas`) | Capturas/screenshots gravadas (`0600`). |
| `~/.pi-browser` | Workspace da extensão Chrome. |
| `<sessionDir>/artifacts/<session-id>/` | Scripts de launch, prompts e atividade de subagentes. |
| `$TMPDIR/pi-code-subagents/tmux-<pid>.conf` | Config do servidor tmux dedicado (`remain-on-exit`, status off, histórico 10000 linhas). |
| `$TMPDIR/pi-code-subagents/attach-*.sh` | Scripts de attach usados ao abrir o chat nativo numa janela de terminal. |

## Arquivos de configuração JSON

### `.pi/action-guard.json`

Controla o opt-out de confirmação do `action-guard` no projeto:

```json
{
  "skipConfirmation": true
}
```

- Criado quando o usuário escolhe `Sim, e não perguntar mais neste projeto` no diálogo; preserva outras chaves existentes.
- Lido a cada ação de risco (JSON inválido/arquivo ausente = pergunta normalmente).
- Vale para novas sessões e execuções headless no projeto.
- Para voltar a perguntar: apague o arquivo ou mude para `"skipConfirmation": false`.
- Não desativa os bloqueios rígidos do `guard`.

### `.pi/subagents.json` e `<agent-dir>/subagents.json`

Mapa de modelo por nome de perfil, com chaves extras preservadas:

```json
{
  "models": {
    "Explore": "opencode-go/deepseek-v4.1-flash",
    "general-purpose": "provider/model-id"
  }
}
```

- Precedência do modelo usado em `subagent`: `model` do parâmetro > `.pi/subagents.json` (local) > `<agent-dir>/subagents.json` (global) > `model` do frontmatter do perfil > padrão da sessão/agent-dir.
- JSON inválido ou valores não-string não derrubam o spawn: viram `models: {}` e geram erro/aviso na UI.
- `/subagents` edita esses arquivos interativamente (escolher modelo, limpar escolha, escolher escopo projeto/global); limpar remove a chave dos dois arquivos.
- O picker considera modelos disponíveis na sessão (`scopedModels`/`modelRegistry`), filtrando por substring case-insensitive.

### `config.json` (raiz do pacote, opcional)

```json
{
  "status": {
    "enabled": false
  }
}
```

- Ausente: widget/status de subagentes habilitado (`enabled: true`), limite de linhas 4.
- `parseStatusConfig` aceita somente `status.enabled` booleano; chaves desconhecidas em `status` ou JSON inválido geram erro no carregamento da extensão `subagents` (`loadStatusConfig()` é chamado no load).

## Configuração de agentes (`pi/agents/*.md` ou `.pi/agents/*.md`)

Os perfis são arquivos Markdown com frontmatter entre `---` e corpo usado como identidade/instruções:

```markdown
---
name: Explore
description: Fast read-only code-search agent...
tools: read, grep, find, ls
system-prompt: append
auto-exit: true
---

You are an Explore subagent...
```

### Frontmatter

| Chave | Valores | Descrição |
|---|---|---|
| `name` | string | Nome do perfil (default: nome do arquivo sem `.md`). |
| `description` | string | Descrição exibida em `subagents_list`/lembretes. |
| `model` | string | Modelo padrão do perfil (formato do Pi, ex.: `provider/model`). |
| `thinking` | string | Nível de thinking passado ao filho (`--model modelo:thinking`). |
| `tools` | lista separada por vírgula | Allowlist de tools do filho; `--tools` é montada a partir dela (+ `ask_question` e, se `subagent_agents` existir, as tools de spawn). |
| `skill` / `skills` | lista separada por vírgula | Skills passadas ao filho como prompts `/skill:<nome>` antes da tarefa. |
| `subagent_agents` | lista separada por vírgula | Concede o toolset de spawn e limita quais agentes o filho pode iniciar (`PI_SUBAGENT_ALLOWED`). A presença do campo é o que concede a delegação, não `tools`. |
| `auto-exit` | `true`/`false` | Agente autônomo encerra a sessão ao fim do turno; usado nos perfis empacotados (`true`). |
| `interactive` | `true`/`false` | Sobrescreve o comportamento interativo; default é o inverso de `auto-exit`. |
| `system-prompt` | `append`/`replace` | Como o corpo é enviado ao filho: `--append-system-prompt` (default) ou `--system-prompt`. |
| `session-mode` | `standalone`/`lineage-only`/`fork` | Modo da sessão do filho; `fork` herda o contexto da conversa da sessão pai. |
| `cwd` | string | Diretório de trabalho padrão do perfil (pode ser sobrescrito por `cwd` no parâmetro). |
| `cli` | `"claude"` | Backend opcional do CLI `claude` (exceção funcional do vendor); perfis normais usam `pi --print`. |
| `disable-model-invocation` | `true`/`false` | Oculta o perfil da listagem retornada por `subagents_list` (e do lembrete? não; ver implementação de `discoverAgentDefinitions` no tool). |

### Ordem de descoberta e sobrescrita

1. Empacotados: `pi/agents/*.md`
2. Globais: `<agent-dir>/agents/*.md`
3. Projeto: `.pi/agents/*.md`

Arquivos de escopos posteriores sobrescrevem perfis com o mesmo `name`. O `cwd` do parâmetro (ou o `cwd`/diretório do agente) define onde o filho roda e quais `.pi/` locais ele enxerga.

### Perfis empacotados

| Perfil | Tools | Notas |
|---|---|---|
| `Explore` | `read, grep, find, ls, web_search` | Read-only; rápido; `auto-exit: true`. |
| `Plan` | `read, grep, find, ls, web_search` | Read-only; planos numerados; `auto-exit: true`. |
| `general-purpose` | `read, write, edit, bash, grep, find, ls, web_fetch, web_search` | `subagent_agents: Explore, Plan`; pode delegar. |
| `fork` | `read, write, edit, bash, grep, find, ls, web_fetch, web_search` | `session-mode: fork`; herda contexto; não delega. |

Nenhum perfil empacotado fixa `model`/`thinking`; o modelo segue a precedência acima e o padrão do agent-dir/sessão.

## Recursos de projeto

### Regras `.pi/rules/`

- Todos os arquivos `.md` encontrados recursivamente em `.pi/rules` são lidos e injetados em bloco `<system-reminder>` com título `# Project rules (.pi/rules)` e o caminho relativo de cada arquivo.
- Ordenados por caminho; alterações são refletidas no próximo refresh (`session_start`/`before_agent_start`).
- Use para convenções e instruções que devem prevalecer sobre o comportamento padrão do agente; evitar segredos.

### Skills `.pi/skills/`

- Estrutura por skill: `.pi/skills/<nome>/SKILL.md` (frontmatter `name`, `description`; demais instruções no corpo).
- `resources_discover` declara `.pi/skills` ao Pi; a tool `skill` recebe a lista de skills do `systemPromptOptions` e devolve o conteúdo pelo nome exato.
- Skills do pacote em `skills/`: `code-review`, `dataviz`, `simplify`, `verify`.
- `disableModelInvocation` (se presente) remove a skill da lista de disponíveis na mensagem de erro/descoberta.

### Templates `.pi/prompts/` e `prompts/`

Arquivos `.md` com frontmatter opcional (`description`, `argument-hint`) e corpo com substituições do Pi:

- `$1`, `$2`, ... — argumentos posicionais.
- `$@` / `$ARGUMENTS` — todos os argumentos.
- `${1:-default}` — argumento 1 ou valor padrão.
- `${@:-default}`, `${@:N}`, `${@:N:L}` — variações de lista.

Templates do pacote: `plan.md`, `review.md`, `verify.md`. `/review` e `/verify` funcionam como comandos slash; `/plan` é encoberto pelo comando de extensão `/plan` (plan mode) porque comandos de extensão têm precedência (ver [Ferramentas](ferramentas.md#comandos)).

## Variáveis de ambiente

### Pi e subagentes

| Variável | Escopo | Descrição |
|---|---|---|
| `PI_CODING_AGENT_DIR` | Pi/agentes/ai-memory | Agent dir alternativo (equivale a `--agent-dir`); resolve `auth.json`, `subagents.json`, `agents/` e o destino de `extensions/ai-memory-pi.ts` gerado pelo `make sync`/`make sync-local`. |
| `PONYTAIL_DEFAULT_MODE` | ponytail (pacote Pi) | Nível inicial do ponytail (`lite`, `full`, `ultra`, `off`; default `full`); também configurável em `~/.config/ponytail/config.json` (`defaultMode`). |
| `PI_SUBAGENT_*` | interno dos filhos | `PI_SUBAGENT_AGENT`, `PI_SUBAGENT_NAME`, `PI_SUBAGENT_ALLOWED`, `PI_SUBAGENT_SESSION`, `PI_SUBAGENT_ID`, `PI_SUBAGENT_AUTO_EXIT`, `PI_SUBAGENT_NATIVE`, `PI_SUBAGENT_INBOX`, `PI_SUBAGENT_ACTIVITY_FILE`, `PI_SUBAGENT_SURFACE`, `PI_SUBAGENT_SHELL_READY_DELAY_MS` (delay opcional de shell ready em ms) são definidos pelo `subagents` ao iniciar/retomar filhos. |
| `PI_SUBAGENTS_NATIVE` | `0`/`1` | Força desligar/ligar o backend tmux com Pi interativo; sem a variável, liga quando o Pi pai está em TUI (`mode=tui`, `hasUI`) e `tmux` está disponível, senão usa `pi --print` headless. |
| `PI_SUBAGENTS_TMUX_BIN` | `tmux` | Binário tmux usado nas sessões nativas e no `display-popup`. |
| `PI_SUBAGENTS_TMUX_SOCKET` | `pi-code-subagents-<pid>` | Nome do servidor tmux dedicado aos subagentes (isola do tmux do usuário). |
| `PI_SUBAGENTS_TERMINAL` | detectado | Executável de terminal usado para abrir o chat nativo fora do tmux (ex.: `ghostty`, `foot`, `alacritty`); se ausente, usa Ghostty/terminal conhecido do PATH. |
| `PI_SUBAGENTS_AMBIENT_TMUX_BIN` | `tmux` | Cliente tmux usado para `display-popup` quando o Pi roda dentro do tmux. |
| `PI_CLAUDE_SENTINEL` | exceção funcional | Sentinela para o backend opcional `cli: "claude"` do `pi/subagents`. |
| `HOME` | runtime | Base do workspace `~/.pi-browser`, de `~/.local/bin/ai-memory`, dos dados `~/.local/share/ai-memory` e de `~/.cache/...`. |
| `XDG_RUNTIME_DIR`, `XDG_CACHE_HOME` | runtime | Onde ficam `pi-browser/relay.json` e as capturas do browser. |

### Browser relay

| Variável | Default | Descrição |
|---|---|---|
| `PI_BROWSER_RELAY_PORT` | `8809` | Porta base; candidatos `base`, `base+1`, `base+2`, `base+3`. |
| `PI_BROWSER_EXTENSION_ID` | `bkpalidcolmdagdnaangpikcnablphej` | ID da extensão Chrome autorizada (o `key` em `browser/public/manifest.json` gera esse ID). |
| `PI_BROWSER_ALLOW_ANY_EXTENSION` | desligado | `1` aceita qualquer origem `chrome-extension://`. |
| `PI_BROWSER_REQUIRE_HELLO` | ligado | `0` desliga a exigência de `hello`. |
| `PI_BROWSER_WS_SECRET` | vazio | Segredo opcional exigido no campo `secret` do `hello`. |
| `PI_BROWSER_DEBUG` | desligado | `1` logs de debug no stderr. |

### Makefile

| Variável | Default | Uso |
|---|---|---|
| `PI` | `pi` | Binário do Pi. |
| `GLOBAL_AGENT_DIR` | `~/pi/agent` | Agent dir global de origem para copiar catálogo/auth. |
| `ISO_AGENT_DIR` | `<repo>/.pi/pi-isolated` | Agent dir isolado dos alvos `iso`/`pi`/`models`. |
| `PI_FLAGS` | `--no-approve` | Flags extras passadas a todos os `pi`. |
| `PI_ARGS` | vazio | Argumentos adicionados ao final de `make pi`/`make models`. |
| `COPY_AUTH` | `1` | Se `1`, copia `auth.json` no `iso` quando ausente. |
| `PROVIDER`, `MODEL`, `THINKING` | vazio | Sobrescrevem settings do agent dir isolado. |
| `XDG_DATA_HOME` | `~/.local/share` | Base padrão de `SYNC_DIR`. |
| `SYNC_DIR` | `$(XDG_DATA_HOME)/pi-code-harness` | Pasta da cópia de produção criada/atualizada por `make sync`. |
| `SYNC_AGENT_DIR` | `$(GLOBAL_AGENT_DIR)` | Agent dir alvo onde `make sync`/`make sync-local` registram o pacote no Pi via `pi install`. |

### Scripts
- `PI_BIN` em `scripts/sync.sh`: binário alternativo ao `pi`.
- `AI_MEMORY_BIN` em `scripts/sync.sh`: binário alternativo do `ai-memory` (default: `PATH` ou `~/.local/bin/ai-memory`).
- `ROOT`, `AGENT_DIR` e `SYNC_DIR` em `scripts/sync.sh`: sobrescrevem a raiz do repositório, o agent dir alvo e a pasta da cópia (o Makefile passa `PI`, `ROOT`, `AGENT_DIR`, `SYNC_DIR`). `AGENT_DIR` também vira `PI_CODING_AGENT_DIR` em `ai-memory upgrade`/`setup`. O ponytail é instalado/atualizado pelo próprio `pi` em `AGENT_DIR` a partir de `git:github.com/DietrichGebert/ponytail`.
- `BENCH_KEEP=<dir>` em `scripts/benchmark.sh`: copia os diretórios de fixture usados para inspeção.
- `PI_BIN` em `tests/load.test.ts`: binário alternativo ao `pi`.

## Persistência de sessão e escopo

Resumo (detalhes e formatos em [Arquitetura](arquitetura.md#persistência-de-sessão)):

| Config/estado | Onde vive | Sobrevive a `/reload`? | Sobrevive a nova sessão? | Observações |
|---|---|---|---|---|
| Read-before-edit (`pi-code.file-state`) | Entry de sessão | Sim (restaurado do branch) | Não | Também acompanha `session_tree`. |
| Tasks (`pi-code.tasks`) | Entry de sessão | Sim | Não | Mesmo mecanismo. |
| Plan mode (`pi-code.plan-mode`) | Entry de sessão | Sim | Não | `toolsBefore` restaura toolset. |
| Opt-out action-guard sessão (`pi-code.action-guard`) | Entry de sessão | Sim | Não | Restaurado no branch. |
| Opt-out action-guard projeto | `.pi/action-guard.json` | Sim | Sim | Apague ou mude `skipConfirmation` para reativar. |
| Modelos de subagentes local | `.pi/subagents.json` | Sim | Sim | Editável por `/subagents`. |
| Modelos de subagentes global | `<agent-dir>/subagents.json` | Sim | Sim | Editável por `/subagents`. |
| Regras/skills/prompts/agentes projeto | `.pi/...` | Sim | Sim | Descobertos ao carregar/recarregar. |

## Segurança e limites de configuração

- `.pi/action-guard.json` e `.pi/subagents.json` são lidos do projeto; revise antes de confiar em repositórios de terceiros (o Pi aplica project trust para packages, mas os arquivos do harness são lidos pelo cwd).
- O `guard`/`action-guard` não é sandbox: regex/regras de conveniência; execute o Pi com usuário/container restrito para isolamento real.
- Credenciais permanecem no `auth.json` do agent-dir; o `quota` só lê e consulta os endpoints externos, não grava credenciais.
- O relay do browser só escuta em `127.0.0.1`, valida origem/ID da extensão e grava token privado (`0600`); `PI_BROWSER_ALLOW_ANY_EXTENSION` e `PI_BROWSER_REQUIRE_HELLO=0` reduzem essa proteção e devem ficar desligados fora de desenvolvimento.
