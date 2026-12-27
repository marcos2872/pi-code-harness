# Ferramentas, comandos, flags e atalhos

Referência da superfície exposta ao modelo e ao usuário. Para detalhes de implementação, ver [Arquitetura](arquitetura.md); para arquivos e variáveis, ver [Configuração](configuracao.md).

## Ferramentas do harness

Tools nativas do Pi usadas pelo harness: `read`, `edit`, `write`, `bash`, `grep`, `find`, `ls`, `powershell` (quando aplicável), `tool_search` e `codemode`. O harness adiciona:

| Tool | Exposição | Parâmetros | Comportamento |
|---|---|---|---|
| `task_create` | codemode | `subject` (obrigatório), `description?`, `activeForm?` | Cria task com status `pending` e id incremental; retorna `{ task }`. |
| `task_update` | codemode | `id`, `status?` (`pending`/`in_progress`/`completed`/`cancelled`), `subject?`, `description?`, `activeForm?` | Atualiza campos e persiste no entry `pi-code.tasks`; retorna `{ task }`. |
| `task_get` | codemode | `id` | Retorna uma task formatada e `{ task }`. |
| `task_list` | codemode | — | Lista tasks da sessão e `{ tasks }`. |
| `enter_plan_mode` | deferred | — | Ativa plan mode read-only e remove `edit`/`write` das tools ativas. |
| `exit_plan_mode` | deferred | `plan` (string obrigatória) | Apresenta o plano para aprovação; com UI pede confirmação; sem UI exige `--pi-code-plan-auto-approve`, senão nega. |
| `bash_background` | codemode | `command`, `timeout?` (segundos, default 600, 1..7200), `description?` | Executa em background, retorna `{ id, command }` e entrega `<task-notification>` ao terminar. |
| `skill` | direta | `skill` (nome exato), `args?` | Devolve o `SKILL.md` da skill + diretório-base + argumentos. |
| `subagent` | direta | `agent`, `task`, `name?`, `model?`, `cwd?` | Dispara subagente em background (Pi interativo nativo em pane tmux no TUI com tmux; fallback headless); resultado chega como mensagem steer. |
| `subagent_message` | direta | `name`, `message` | Envia mensagem: steer se estiver rodando, retoma sessão se já terminou. |
| `subagents_list` | direta | — | Lista perfis disponíveis (pacote, global e projeto). |
| `ask_question` | direta (somente filho) | `question` | Pergunta ao orquestrador e mantém a sessão do filho aberta aguardando resposta. |

- Exposição `codemode`: a tool não é declarada por padrão, mas pode ser chamada por scripts `codemode` (`await tools.<nome>(args)`) e carregada por `tool_search`; ferramentas MCP também usam `codemode` por padrão. `tool_search` e `codemode` ficam ativos automaticamente no harness; tools diretas continuam declaradas e também são chamáveis por scripts.

### Regras de `subagent` e `subagent_message`
- `subagent` é fire-and-forget: a chamada retorna imediatamente; não faça polling, `sleep`, `tail` ou leitura de arquivos de sessão. O resultado chega como mensagem steer que inicia novo turno.
- Vários subagentes independentes podem ser disparados em paralelo numa mesma resposta; espere entregas em vez de consultar status.
- O `name` é único na sessão, servido depois para `subagent_message` (rodando ou já concluído); nomes padrões são gerados e reservados para evitar colisão.
- Auto-spawn é bloqueado quando o filho tenta iniciar o mesmo `agent`; com `PI_SUBAGENT_ALLOWED` definido, o filho só pode iniciar agentes permitidos pelo perfil.
- `fork` herda o contexto da conversa (`session-mode: fork`); perfis novos (`standalone`/`lineage-only`) recebem o contexto inicial via prompt/artefato.

## Ferramentas vendorizadas

### `ask_user_question`
Parâmetros: `question` (obrigatório), `details?` (contexto extra), `options?` (`[{ label, value?, description? }]`), `multiSelect?`.

- Sem `options` (ou lista vazia): modo texto via `ctx.ui.editor`.
- Com `options` e `multiSelect` falso: seleção única; com `multiSelect: true`: seleção múltipla.
- Opções sempre incluem `Other` para texto livre (salvo se já existir opção chamada `Other`; nesse caso vira `Other (custom)`).
- Só funciona com UI interativa; sem UI retorna status `unavailable`.
- Resultado estruturado em `details`: `status` (`answered`/`cancelled`/`unavailable`), pergunta, modo, respostas e contexto; o texto devolvido ao modelo começa por `User answered:`, `User selected:` ou `User cancelled the question`.

### `web_fetch`
Parâmetro: `url` (string). Retorna markdown legível com cabeçalho de título/fonte quando houver.

- HTML: `linkedom` + Readability + Turndown (com extração especial para conteúdo RSC/Next.js e detecção de página JS-rendered).
- PDF: `unpdf` (máximo 100 páginas extraídas; primeiras páginas se maior); resposta PDF limitada a 20 MB.
- Texto puro/outros conteúdos textuais: retornado diretamente.
- Limites: timeout de 30 s por requisição HTTP/Jina e tamanho máximo de resposta HTTP 5 MB; tipos binários (imagem/áudio/vídeo/zip) são rejeitados.
- Fallback: quando a extração HTTP falha (conteúdo JS/incompleto/erro de extração), tenta `https://r.jina.ai/<url>` com timeout de 30 s.
- Erros retornam `Error` com detalhes e sugestão de URL alternativa/`web_search`; não há cache.

### `web_search`, `fetch_content` e `source_check` (pi-web-access)
Fornecidas pelo pacote externo `pi-web-access`, instalado/atualizado pelo `make sync`/`make sync-local` (`npm:pi-web-access`).

- Sem configuração usa a busca keyless do MCP da Exa (a query sai para a Exa); provedores pagos opcionais ficam em `~/.pi/agent/web-search.json`.
- Os perfis empacotados incluem `web_search`; o filho carrega a extensão de `<agent-dir>/npm/node_modules/pi-web-access/dist` com `--no-extensions` + `-e`.

### `ask_question`
Disponível apenas no processo filho de subagente (`PI_SUBAGENT_SESSION` definido). Envia uma pergunta ao orquestrador (arquivo `<sessionFile>.ask`), suprime o auto-exit naquele turno e mantém a sessão aberta; a resposta chega como próxima mensagem via `subagent_message`. Uso incorreto fora de filho lança erro explicativo.

### `safe_bash` (opcional em perfis)
Tool registrada por `pi/subagents/tools/safe-bash.ts` quando um perfil lista `safe_bash` em `tools`. Executa bash bloqueando padrões perigosos (ex.: `rm -rf /`, `sudo`, `mkfs`, `dd if=`, fork bomb, redirecionamento para `/dev/sd*`, `chmod 777 /`, `chown root`, `curl|sh`, `wget|sh`, `shutdown`, `reboot`, `kill -9 1`, `killall`). Não substitui o `guard`.

### Ferramentas `browser_*`
18 tools expostas pelo `browser-relay`: `browser_tabs_context`, `browser_tabs_create`, `browser_tabs_attach`, `browser_tabs_close_tab`, `browser_navigate`, `browser_read_page`, `browser_find`, `browser_get_page_text`, `browser_form_input`, `browser_computer`, `browser_javascript_tool`, `browser_read_console_messages`, `browser_read_network_requests`, `browser_resize_window`, `browser_update_plan`, `browser_upload_image`, `browser_gif_creator`, `browser_batch`. Parâmetros e descrição completa em [Extensões e browser](extensoes.md#browser-relay-e-browser).

## Guardrails

### `guard` — bloqueios rígidos
- Hook `tool_call` para `bash`/`powershell` (comandos) e `read`/`write`/`edit` (caminhos).
- Bloqueia comandos: `sudo` em qualquer posição; `rm` recursivo+forçado ou `--no-preserve-root` na raiz (`/`, `/*`); `git push` forçado (`-f`/`--force`, inclusive flags agrupadas); `git reset --hard`; `git clean -f`; `git reflog expire`; `git gc --prune`; `mkfs*`; `wipefs`/`parted`/`fdisk`/`gdisk`/`sgdisk`/`cryptsetup`; `dd of=/dev/...`; `find ... -delete`; `shutdown`/`reboot`/`halt`/`poweroff`; `systemctl shutdown|reboot|halt|poweroff`; `curl|wget ... | sh|bash|...`.
- Bloqueia caminhos: `.env` e `.env.*` (exceto sufixos `.example`, `.sample`, `.template`, `.dist`); qualquer caminho contendo segmento `.ssh`.
- `/guard` alterna ou fixa (`on`/`off`) o desligamento na sessão; `--guard-disabled` começa desligado; selo `⚠ GUARD OFF` no rodapé (`status` key `" guard"`); ao desligar, mostra aviso informando que os bloqueios deixam de valer.
- Bloqueios retornam `{ block: true, reason }` em inglês para o modelo; o comando `/guard` e avisos são em português.

### `action-guard` — confirmação com opt-out
Aplica em `bash`, `powershell` e `bash_background` durante `tool_call`. Com UI, mostra um seletor com explicação do risco, trecho detectado e comando completo (limitado a 1200 chars):

| Opção | Efeito |
|---|---|
| `Sim, executar agora` | Permite apenas esta execução. |
| `Não` | Bloqueia (retorna `Blocked by user (...)`). |
| `Sim, e não perguntar mais nesta sessão` | Permite esta execução e desativa novas confirmações nesta sessão; persiste no entry `pi-code.action-guard`. |
| `Sim, e não perguntar mais neste projeto` | Permite esta execução e grava `{"skipConfirmation": true}` em `.pi/action-guard.json`; vale também em novas sessões/execuções headless no projeto. |

- `Esc`/cancelamento no seletor equivale a bloquear.
- Sem UI, ações de risco são bloqueadas com motivo em inglês (a menos que a sessão/projeto já tenha opt-out).
- Regras: as mesmas listadas em [Arquitetura](arquitetura.md) (git push/pull forçado, reset --hard, clean -f, rm recursivo/forçado fora de pastas temporárias, chmod/chown recursivo, killall/pkill/kill -9, systemctl, npm/pnpm/yarn publish, gh merge/release, curl|wget para shell, SQL destrutivo).
- O `guard` continua bloqueando seus casos rígidos independentemente do opt-out do `action-guard`.

## Comandos

### Comandos de extensão

| Comando | Sintaxe | Efeito |
|---|---|---|
| `/tasks` | `/tasks` | Mostra a lista de tasks da sessão (notificação). |
| `/bg` | `/bg` | Abre o painel de logs dos shells em segundo plano (rodando e histórico recente); `k` para o shell selecionado, `Esc` volta ao chat. |
| `/agents` | `/agents` | Abre o painel dos subagentes em execução: transcript da sessão em progresso, `Enter`/`a` abre o chat nativo (popup tmux ou janela do terminal), `m` mensagem, `k` parar, `Esc` volta ao chat. |
| `/plan` | `/plan [on\|off]` | Alterna (ou liga/desliga) o plan mode read-only. Sem argumento alterna. |
| `/subagent` | `/subagent <agent> [task]` | Envia uma mensagem ao modelo pedindo spawn via `subagent`; sem `task` usa instrução de espera. |
| `/subagents` | `/subagents` | Abre o seletor interativo de modelo por agente (escopo projeto/global); em headless avisa que requer modo interativo. |
| `/cota` | `/cota [filtro \| fechar \| close]` | Consulta e mostra cotas do GitHub Copilot/OpenCode Go; filtro casa id/título (ex.: `go`, `copilot`); `fechar`/`close` fecha o painel. Em headless imprime no stdout (ou stderr em `--mode json`). |
| `/transcribe` | `/transcribe [status \| chave \| limpar]` | Configura a chave do OpenRouter para transcrição de voz (`fish-audio/transcribe-2-pro:free`, pt). Sem argumento ou com `chave`, sempre abre o modal; chave nova substitui a anterior e cancelar/vazio mantém a atual; `status` mostra sem modal; `limpar` remove. Em headless imprime o status. |
| `/guard` | `/guard [on \| off]` | Alterna (ou fixa) o bloqueio rígido do guard na sessão. |

### Templates de prompt (`prompts/` e `.pi/prompts/`)

| Comando | Uso |
|---|---|
| `/review [foco]` | Revisa o diff atual com foco opcional. |
| `/verify [escopo]` | Verifica a mudança de ponta a ponta com escopo opcional. |
| `/plan [tarefa]` | Template `prompts/plan.md` existe, mas **o comando de extensão `/plan` tem precedência** (ver abaixo). |

> O Pi expande templates de `prompts/` e `.pi/prompts/` como comandos slash. Como o harness registra o comando `/plan` (plan mode), o template `prompts/plan.md` fica encoberto por esse comando. Use `/plan` para alternar o modo read-only e `enter_plan_mode`/`exit_plan_mode` para o fluxo de planejamento; para produzir um plano textual sem o comando, use uma instrução direta ou `/review`/`/verify`.

### Comandos nativos do Pi (referência)
`/reload` recarrega extensões/templates; `/compact` aciona a compactação (o harness substitui o resumo pelo prompt de 9 seções); `/new`, `/resume`, `/fork`, `/tree` gerenciam sessões; `/model`/seletor de modelo e demais comandos são definidos pelo Pi. Consulte `pi --help` e a documentação do Pi instalado.

## Flags

| Flag | Origem | Efeito |
|---|---|---|
| `--guard-disabled` | `pi/extensions/guard.ts` | Começa a sessão com o guard rígido desligado. |
| `--pi-code-plan-auto-approve` | `src/plan-mode.ts` | Permite `exit_plan_mode` sem UI (automação); sem essa flag e sem UI, a aprovação é negada. |

## Atalhos

| Atalho | Escopo | Ação |
|---|---|---|
| `Ctrl+Alt+O` | Sessão filha de subagente (`subagent-done.ts`) | Alterna expandir/colapsar o widget de identidade/ferramentas do subagente. |
| `Ctrl+Alt+B` | Sessão principal (`background-shells-ui.ts`) | Abre o painel de logs dos shells em segundo plano. |
| `Ctrl+Alt+S` | Sessão principal (`pi/subagents/index.ts`) | Abre o painel dos subagentes em execução. |
| `F2` / `Alt+M` / `Ctrl+Alt+M` | Sessão principal (`pi/extensions/transcribe.ts`) | Inicia/para a gravação de voz; o texto transcrito entra no campo de input. Use `F2` dentro do arapua (o terminal dele descarta Alt+letra e Ctrl+Alt+letra); `Alt+M`/`Ctrl+Alt+M` funcionam em terminais normais. Também alternável clicando em `mic`, fixo à direita da linha de status do rodapé. |

Atalhos nativos do Pi úteis no dia a dia (não registrados pelo pacote; configuráveis nas keybindings do Pi):

| Atalho | Ação |
|---|---|
| `Ctrl+O` | Expandir/colapsar saída de tools (também exibido como dica `app.tools.expand` no widget de subagente). |
| `Ctrl+L` | Abrir seletor de modelos. |
| `Ctrl+P` / `Shift+Ctrl+P` | Próximo/anterior modelo. |
| `Shift+Tab` | Ciclar nível de thinking. |
| `Ctrl+T` | Colapsar/expandir blocos de thinking. |
| `Escape` | Cancelar/abortar execução. |
| `Ctrl+G` | Abrir editor externo. |
| `Alt+Enter` | Enfileirar mensagem de follow-up. |

## Perfis de subagente

Perfis empacotados em `pi/agents/` (projeto em `.pi/agents/` e global em `<agent-dir>/agents/` sobrescrevem pelo nome, nessa ordem de precedência):

| Perfil | Descrição | Tools | Delegação / modo |
|---|---|---|---|
| `Explore` | Busca rápida somente leitura de código, símbolos e referências. | `read, grep, find, ls, web_search` | `auto-exit: true`; `system-prompt: append`. |
| `Plan` | Arquiteto de software somente leitura; devolve plano numerado. | `read, grep, find, ls, web_search` | `auto-exit: true`; `system-prompt: append`. |
| `general-purpose` | Trabalho de codificação completo, autônomo, com verificação. | `read, write, edit, bash, grep, find, ls, web_fetch, web_search` | Pode delegar a `Explore`/`Plan` (`subagent_agents`); `auto-exit: true`. |
| `fork` | Fork da conversa atual que compartilha contexto. | `read, write, edit, bash, grep, find, ls, web_fetch, web_search` | `session-mode: fork`; não re-delega; `auto-exit: true`. |

Campos de frontmatter suportados e precedência de modelo estão em [Configuração](configuracao.md).

## Formato de retorno de bloqueios

Hooks `tool_call` retornam `{ block: true, reason: string }`. Bloqueios do `guard`, `file-state`, `plan-mode` e `action-guard` usam inglês no `reason` (voltado ao modelo); mensagens de UI, notificações, `/cota`, `/guard`, `/plan` e prompts de confirmação são em português.
