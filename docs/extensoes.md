# Extensões e browser

Além do `src/`, o `package.json` expõe sete extensões Pi (`pi.extensions`) além de `skills/` e `prompts/`. Cerca de `pi/subagents` e do `browser/` contêm o código vendorizado do `agents-config`/extensão Chrome local.

## `guard` (`pi/extensions/guard.ts` + `pi/lib/guard-rules.ts`)

- **Papel**: bloqueios rígidos de segurança em ações de shell e caminhos de credenciais.
- **Hooks**: `tool_call`; flag `--guard-disabled`; comando `/guard [on|off]`; status de rodapé `" guard"` com `⚠ GUARD OFF`.
- **Ferramentas de shell**: `bash`, `powershell` (não `bash_background`; esse fica coberto pelo `action-guard` para confirmação). **Arquivos**: `read`, `write`, `edit`.
- **Comandos bloqueados**: `sudo`; `rm` recursivo+forçado ou `--no-preserve-root` na raiz (`/`, `/*`); `git push` forçado (`-f`/`--force`/flags agrupadas com `f`); `git reset --hard`; `git clean -f`; `git reflog expire`; `git gc --prune`; `mkfs*`; `wipefs`/`parted`/`fdisk`/`gdisk`/`sgdisk`/`cryptsetup`; `dd of=/dev/...`; `find ... -delete`; `shutdown`/`reboot`/`halt`/`poweroff`; `systemctl shutdown|reboot|halt|poweroff`; `curl|wget ... | sh|bash|...`.
- **Caminhos bloqueados**: `.env` e `.env.*` (exceto `.example`/`.sample`/`.template`/`.dist`); qualquer caminho com segmento `.ssh`.
- **Mensagens**: `reason` do bloqueio em inglês (para o modelo); comando/avisos de UI em português. O estado de desligado é só da sessão (não persiste).
- **Testes**: `pi/lib/guard-rules.test.ts` (regras puras) e `pi/lib/guard-toggle.test.ts` (toggle/flag/status).

## `action-guard` (`src/action-guard.ts` + `src/action-guard-core.ts`)

- **Papel**: camada de confirmação do usuário para ações destrutivas/externas que passam pelo `guard`.
- **Hooks**: `tool_call` (`bash`, `powershell`, `bash_background`), `session_start`, `session_tree`.
- **Regras** (`classifyAction`): `git push` forçado (`--force`/`-f`/`--force-with-lease`/refspec `+`) e `git pull` forçado, `git reset --hard`, `git clean -f`, `rm` recursivo/forçado (`-r`/`-f`/`--recursive`/`--force`) fora de pastas temporárias (`/tmp`, `/var/tmp`, `$TMPDIR`, `mktemp`), `chmod`/`chown`/`chgrp` recursivo, `killall`/`pkill`/`kill -9`, `systemctl start|stop|restart|enable|disable`, `npm|pnpm|yarn publish`, `gh pr merge`/`gh release create|delete`, `curl|wget | sh`, `DROP TABLE|DATABASE|SCHEMA`/`TRUNCATE TABLE`.
- **UI**: `ctx.ui.select` com título `Confirmar ação potencialmente destrutiva?`, explicação do risco em português, `Trecho detectado`, comando completo limitado a 1200 chars e as 4 opções descritas em [Ferramentas](ferramentas.md).
- **Persistência**: opt-out de sessão no entry `pi-code.action-guard`; opt-out de projeto em `.pi/action-guard.json` (`{"skipConfirmation":true}`, preserva outras chaves). Sem UI, ações de risco são bloqueadas, a menos que já exista opt-out; o opt-out de projeto vale inclusive em headless.
- **Testes**: `tests/action-guard.test.ts` cobre classifier, snippet, opções, sessão (persistência/restauração) e projeto (arquivo, preservação de chaves, headless).

## `ask_user_question` (`pi/extensions/ask-user-question.ts`)

Port MIT de `amosblomqvist/pi-config` (cabeçalho preservado).

- **Tool**: `ask_user_question` (`question`, `details?`, `options?`, `multiSelect?`).
- **Funcionamento**: sem opções → editor de texto; com opções → seletor único ou múltiplo em TUI customizada; opção `Other`/`Other (custom)` permite texto livre; uso de mutex global para diálogos concorrentes.
- **Resultado**: `content` textual (`User answered: ...`, `User selected: ...`, `User cancelled the question`) e `details` estruturados (`status`: `answered|cancelled|unavailable`; `answers`; `question`; `context`/`details`).
- **Sem UI**: retorna `unavailable` com mensagem `ask_user_question requires interactive mode UI`.
- **Renderização**: `renderCall`/`renderResult` próprios na TUI.
- Sem comandos, flags ou arquivos de configuração.

## `quota` (`pi/extensions/quota.ts` + `pi/lib/quota.ts`)

- **Tool**: nenhuma (não entra no contexto do modelo). **Comando**: `/cota [filtro|fechar|close]`.
- **Credenciais** (somente leitura de `<agent-dir>/auth.json`):
  - GitHub Copilot: `github-copilot.refresh` ou `github-copilot.access`; consulta `https://api.github.com/copilot_internal/user`.
  - OpenCode Go: `opencode-go.key`; consulta `https://opencode.ai/zen/go/v1/usage`.
- **Exibição**: status no rodapé (`ctx.ui.setStatus("cota", ...)`) e painel em widget de texto (`ctx.ui.setWidget("cota", ...)`) filtrado por `filtro` (id/título case-insensitive). Em headless, `/cota` escreve as linhas em stdout (ou stderr com `--mode json`).
- **Ciclo**: com UI, consulta no `session_start` e a cada 10 minutos (`INTERVALO_MS`), timeout de 15 s por requisição. Erros viram aviso e mantêm o último valor bom; sem credenciais mostra mensagem apropriada. Em sessões headless (sem UI, `-p`, benchmark, subagentes) **não consulta a rede no startup**; `/cota` consulta sob demanda.
- **Testes**: `pi/lib/quota.test.ts` (parsers Copilot/Go, formatação de resumo/status/renovação).

## `transcribe` (`pi/extensions/transcribe.ts` + `pi/lib/transcribe.ts`)

- **Papel**: transcrição de voz para o campo de input do chat, em português, via OpenRouter (`fish-audio/transcribe-2-pro:free`).
- **Uso**: `F2` (dentro do arapua), `Alt+M`/`Ctrl+Alt+M` (terminais normais) ou clique em `mic` (fixo à direita da linha de status do rodapé; `● mic` gravando, `... mic` transcrevendo) inicia/para a gravação. O terminal embutido do arapua descarta `Alt+letra` e `Ctrl+Alt+letra` antes de enviar ao PTY (o encoder Ghostty dele só emite bytes quando há texto/utf8, que esses combos não carregam); por isso `F2` é o atalho confiável ali; ao parar, o WAV é enviado para `POST /api/v1/audio/transcriptions` com `language=pt`, as tags `<|speaker:N|>` e cues `[...]` do Fish Audio são removidas e o texto é inserido no editor (sem enviar). O rodapé customizado reaproveita o `FooterComponent` do Pi e substitui a última linha por status (esquerda) + botão `mic` (direita); o clique segue a regra do Pi (mouse encaminhado no modo fullscreen). Usa texto ASCII porque o terminal do arapua não renderiza emojis.
- **Configuração**: `/transcribe` (ou `/transcribe chave`) sempre abre o modal e pede a chave do OpenRouter; chave nova substitui a anterior, e cancelar/vazio mantém a atual. `/transcribe status` mostra o status sem abrir modal; `/transcribe limpar` remove. A chave fica em `<agent-dir>/transcribe.json` (`0600`); `OPENROUTER_API_KEY` do ambiente é usada como fallback. Em headless imprime o status em stdout (ou stderr em `--mode json`).
- **Gravação**: `gst-launch-1.0` com `pulsesrc` (PipeWire/PulseAudio), WAV mono 16 kHz; requer GStreamer com `gstreamer1-plugins-good`. Arquivo temporário é apagado ao fim/erro/encerramento da sessão; gravação em andamento é interrompida no `session_shutdown`.
- **Limites**: tier gratuito do OpenRouter (50 req/dia sem US$10 em créditos; 1000/dia com US$10); o áudio vai para OpenRouter → Fish Audio. Erros HTTP comuns (401/402/429/502) viram avisos em português.
- **Testes**: `pi/lib/transcribe.test.ts` (limpeza de tags, parsing/erros, chamada multipart, config) e `tests/ext-transcribe.test.ts` (comando, rodapé/atalho, fluxo de gravação/transcrição com gravador fake).

## `web_fetch` (`pi/extensions/web-fetch.ts`)

Port MIT de `amosblomqvist/pi-config`, com dependências no `package.json` raiz: `@mozilla/readability`, `linkedom`, `turndown`, `unpdf`.

- **Tool**: `web_fetch({ url })`.
- **Pipeline**: `fetch` com UA de navegador e timeout de 30 s, limite de resposta 5 MB (20 MB para PDF); PDF via `unpdf` (até 100 páginas); HTML via `linkedom` + Readability + Turndown; detecção/extratração de conteúdo RSC/Next.js; texto puro retornado como está; fallback para `https://r.jina.ai/<url>` quando o HTTP falha por parecer JS-rendered/incompleto (também 30 s).
- **Erros**: HTTP não-OK, tipo binário não suportado, resposta grande, HTML sem conteúdo útil ou falhas de rede lançam erro com mensagem (`throw`); o modelo recebe a mensagem e não há cache.
- **Superfície do modelo**: descrição/promptSnippet/guidelines em inglês; instrui a tratar conteúdo como não confiável, não adivinhar URLs e reportar falhas.
- **Nota**: `unpdf` é importado dinamicamente só quando necessário; `readability`/`linkedom`/`turndown` são importados no topo, portanto o pacote precisa de `node_modules` raiz (`npm install`/`make deps`) para carregar esta extensão.

## browser-relay e browser/

### Extensão Chrome MV3 (`browser/`)

- Fonte em `browser/src/`: service worker (background), content script em todos os frames (`run_at: document_start`), offscreen document, módulos de ferramentas (`src/background/tools/*`), protocolo compartilhado (`src/shared/protocol.ts`) e UI/i18n auxiliar.
- Manifesto `browser/public/manifest.json`: MV3, permissões `storage`, `tabs`, `tabGroups`, `scripting`, `debugger`, `activeTab`, `alarms`, `offscreen`, `downloads`; host permissions `<all_urls>`; ícones 16/32/48/128; `key` embutida determina o ID `bkpalidcolmdagdnaangpikcnablphej` (default do `PI_BROWSER_EXTENSION_ID`).
- Build via Vite (3 configs): `background`, `content` e `offscreen`; saída em `browser/dist` (ignorado no Git). `browser/node_modules` também é ignorado.
- Scripts auxiliares: `browser/scripts/make-key.mjs` gera par RSA e imprime `MANIFEST_KEY`/`EXTENSION_ID` (rodar novamente gera novo ID; se trocar, atualize o manifest e `PI_BROWSER_EXTENSION_ID`); `browser/scripts/make-icons.py` gera ícones (requer Pillow e fonte DejaVu).

### Relay do Pi

- Sobe no `session_start` (`void ensureServer()`, não bloqueia o carregamento), escuta apenas em `127.0.0.1` nas portas `PI_BROWSER_RELAY_PORT` .. `+3` (padrão `8809`–`8812`), grava `relay.json` com token privado (`0600`) em `$XDG_RUNTIME_DIR/pi-browser` (fallback cache) e expõe `GET /health`.
- Protocolo WebSocket (protocolo `v: 1`): extensão envia `hello {v, extensionId, secret?}`; relay valida origem `chrome-extension://<id>` (ou qualquer se permitido), ID e `WS_SECRET` opcional, responde `ready {home, workspace}`; depois trafegam `tool_request`/`tool_result` (com imagens/progresso), `ping`/`pong`, `cancel`, `ensure_agent`/`ensure_agent_result`.
- Chamadas HTTP locais internas usam `x-relay-token`; há reuso de relay existente na porta via `/health` (se outro processo já serve) e fallback de portas.
- Imagens devolvidas são gravadas em `$XDG_CACHE_HOME/pi-browser/capturas` (ou `~/.cache/...`), com caminhos anexados ao texto do resultado.

### Ferramentas `browser_*`

| Tool | Descrição / parâmetros principais |
|---|---|
| `browser_tabs_context` | Lista abas do grupo da sessão; `createIfEmpty?`. |
| `browser_tabs_create` | Abre URL no grupo (reusa aba main na mesma origem/em branco); `url?`, `active?`. |
| `browser_tabs_attach` | Move aba existente para o grupo (pede permissão); `tabId?`. |
| `browser_tabs_close_tab` | Fecha aba do grupo; `tabId`. |
| `browser_navigate` | Navega/volta/avança; `url?`, `direction?`, `tabId?`; pede permissão em novos domínios. |
| `browser_read_page` | Árvore de acessibilidade com refs (`ref_N`); `filter?` (`interactive`/`all`), `depth?`, `max_chars?`, `frames?`, `include_hidden?`, `ref_id?`, `tabId?`. |
| `browser_find` | Busca heurística por texto/role/name (até 20 refs); `query`, `max_results?`, `frames?`, `tabId?`. |
| `browser_get_page_text` | Texto principal (article/main/body), sem HTML; `frames?`, `max_chars?`, `tabId?`. |
| `browser_form_input` | Preenche campo por ref; `ref`, `value`, `tabId?`. |
| `browser_computer` | Eventos confiáveis: `action` (`click`, `type`, `key`, `scroll`, `hover`, `screenshot`, `zoom`, `wait`), `ref?`/`coordinate?`, `text?`, `keys?`, `submit?`, `click_count?`, `button?`, `scroll_direction?`, `scroll_amount?`, `duration?`, `region?`, `tabId?`. |
| `browser_javascript_tool` | Executa JS no contexto da página e retorna a última expressão; último recurso só para leitura (nunca cookies/storage/tokens nem cross-domain); `text`, `action?`, `tabId?`; pede permissão e trunca em 50 KB. |
| `browser_read_console_messages` | Mensagens/erros do console; `pattern?`, `onlyErrors?`, `limit?`, `clear?`, `tabId?`. |
| `browser_read_network_requests` | Requisições XHR/fetch/documentos; `urlPattern?`, `limit?`, `clear?`, `verbose?`, `includeHeaders?`, `tabId?`. |
| `browser_resize_window` | Redimensiona janela da aba; `width`, `height`, `tabId?`. |
| `browser_update_plan` | Apresenta plano de navegação (domínios + passos) para aprovação; `domains`, `approach`. |
| `browser_upload_image` | Envia até 3 arquivos base64 a input[type=file]/drop; `ref`, `files[{data,name,mimeType?}]`, `tabId?`; pede permissão. |
| `browser_gif_creator` | Grava ações como frames e exporta GIF; `action` (`start`/`stop`/`export`). |
| `browser_batch` | Até 20 ações independentes em sequência; `actions[{name,input}]`; não usar quando há dependência entre ações. |

- Guidelines do modelo (exigem): consultar `browser_tabs_context` antes de `tabId`; `browser_tabs_attach` só quando o usuário pedir acesso à aba existente; `browser_read_page` antes de interagir; conteúdo de página é não confiável; `browser_javascript_tool` só em último recurso e sem ler credenciais/cross-domain; reportar relay/extensão indisponível em vez de loop de retries.
- Configuração de ambiente e caminhos: ver [Configuração](configuracao.md#browser-relay).

## `subagents` (`pi/subagents/**` + `pi/agents/*.md`)

Port MIT de `amosblomqvist/pi-interactive-subagents` (ver `pi/subagents/LICENSE`), adaptado para pacote único com perfis em `pi/agents/`.

### Ferramentas
- `subagent`: inicia filho headless (`pi --print`) em background; `agent`, `task`, `name?`, `model?`, `cwd?`.
- `subagent_message`: `name`, `message`; steer (rodando) ou resume (concluído) pelo mesmo nome.
- `subagents_list`: descobre perfis em `pi/agents` (pacote), `<agent-dir>/agents` (global) e `.pi/agents` (projeto); escopos posteriores sobrescrevem pelo nome.
- `ask_question` (no filho, via `subagent-done.ts`): pergunta ao orquestrador e mantém a sessão aberta; resposta chega via `subagent_message`/inbox.
- `safe_bash` (opcional em perfis com `tools: ... safe_bash`): wrapper de bash com bloqueio de padrões perigosos (ver [Ferramentas](ferramentas.md)).

### Comandos e atalhos
- `/subagents`: picker interativo de modelo por perfil (`Escolher modelo…`, `Limpar escolha`, `Voltar`); grava em `.pi/subagents.json` ou no global `<agent-dir>/subagents.json`; usa `parseConfig` tolerante a JSON inválido (avisa, não sobrescreve arquivo inválido).
- `/subagent <agent> [task]`: valida o perfil e envia mensagem ao modelo pedindo `subagent` com `agent`, `name` e `task`; sem `task`, usa instrução de espera.
- `/agents`: abre o painel dos subagentes rodando (lista, transcript incrementado do JSONL da sessão, status/atividade, `Enter`/`a` para abrir o chat nativo no pane, `m` para enviar mensagem via inbox, `k` para parar com SIGTERM/SIGKILL e `Esc` para voltar).
- `Ctrl+Alt+O` (somente no processo filho, `subagent-done.ts`): alterna o widget de identidade/tools do subagente.
- `Ctrl+Alt+S` (processo pai): abre o painel `/agents`; clicar numa linha nativa do widget de status (modo fullscreen) abre o chat nativo direto (popup tmux se o Pi pai estiver no tmux; senão nova janela Ghostty/terminal); linha headless/borda abre o painel já naquele subagente.
- Status/widget no processo pai (`pi/subagents/status.ts`, `panel.ts`, `panel-core.ts`): acompanha atividade/estado dos filhos e permite ver a sessão em progresso, abrir o chat nativo, enviar mensagem e parar; o transcript Pi vem do session JSONL (o backend `claude` usa a saída capturada do processo). Desabilitável por `config.json` na raiz do pacote (`{"status":{"enabled":false}}`); limite de 4 linhas no status agregado.

### Execução do filho (sandbox e sessão)
- O filho roda `pi [--print] --session <arquivo>` com env `PI_SUBAGENT_*` e `PI_CODING_AGENT_DIR` resolvido (prefere `.pi/agent` local do cwd do alvo, senão herdado). Em sessão Pi TUI com tmux disponível (ou `PI_SUBAGENTS_NATIVE=1`), os subagentes Pi rodam sem `--print` em panes tmux dedicados (`pi/subagents/tmux.ts`): chat nativo completo, transcript lido do mesmo JSONL, popup tmux (`display-popup`) quando o Pi pai está no tmux ou nova janela Ghostty/terminal. Sem tmux/TUI (`PI_SUBAGENTS_NATIVE=0`), cai no headless `pi --print`. O backend `cli: "claude"` permanece no processo headless. No pane nativo com `auto-exit: true`, abortar o turno (Esc) grava o sidecar `aborted`, encerra o pane e o pai entrega `subagent_result` com `stopped: true`/`exitCode: 143` e remove o widget; perfis `auto-exit: false` seguem interativos.
- Default-deny: `--no-extensions`, `--tools <allowlist>` derivada de `tools` (+ `ask_question` + spawn tools quando o perfil tem `subagent_agents`), e `-e` explícito apenas para `subagent-done.ts`, `mailbox.ts`, `guard.ts`, e as extensões de tools necessárias (`web-fetch.ts`, `subagents/index.ts`, `safe-bash.ts`, etc.).
- O perfil pode definir `system-prompt: append|replace`, tools, skills, thinking, auto-exit, interactive, cwd, session-mode (`standalone`/`lineage-only`/`fork`) e `cli: "claude"` (exceção funcional: executa o CLI `claude` externo em vez de `pi`).
- `fork`/`session-mode: fork` compartilha contexto da conversa; modos sem contexto recebem o prompt do agente e a tarefa via artefato/argumento; o watcher entrega `subagent_result` como steer e mantém mapa nome→sessão para retomada. Subagente parado pelo painel entrega `subagent_result` com `details.stopped: true`/`exitCode: 143` e resumo parcial.
- O filho carrega `mailbox.ts` (entrega mensagens da inbox via `sendUserMessage`) e `subagent-done.ts` (identidade, `ask_question`, auto-exit, gravação de atividade).
- Artefatos (launch scripts, prompts, atividade, sessões) ficam no diretório de sessão do Pi, em `artifacts/<session-id>/`.

### Exceções e limites do vendor
- O suporte ao CLI externo `claude` é funcional e mantido: `cli: "claude"`, `PI_CLAUDE_SENTINEL`, `claudeSessionId`, `source: "claude"` em status e extração de sessão; também `CLAUDE.md` é reconhecido pelo Pi como arquivo de contexto.
- O diretório local ignorado `claude-code/` permanece no `.gitignore` como captura de referência de 327 MB (não versionado).
- Não foram portados do `agents-config`: `prompt-snippets.ts`/`snippets/`, skills/prompts globais e extensões fora do escopo (`browser-use` etc. — o `browser/` é a extensão Chrome MV3 própria).

## ai-memory (integração externa via `make sync`/`make sync-local`)

O [akitaonrails/ai-memory](https://github.com/akitaonrails/ai-memory) não é vendorizado neste repositório; ele é instalado/atualizado pelo método oficial durante o `make sync` e o `make sync-local`:

- Binário ausente: baixa e executa `https://github.com/akitaonrails/ai-memory/releases/latest/download/install.sh` (instala em `~/.local/lib/ai-memory`, link em `~/.local/bin/ai-memory`, checksum verificado pelo próprio instalador).
- Binário presente: executa `ai-memory upgrade` (com `PI_CODING_AGENT_DIR` apontando para o agent dir alvo); se a instalação for gerenciada por pacote ou não houver rede, avisa e mantém a versão instalada.
- Sempre aplica `ai-memory setup --yes --agent pi` com `PI_CODING_AGENT_DIR="$AGENT_DIR"`: configura o serviço do usuário/data dir, hooks, MCP/agente Pi e skills oficiais, gerando `$AGENT_DIR/extensions/ai-memory-pi.ts`.
- O `make sync-local` também instala/atualiza o ai-memory; a diferença é que ele registra o clone do repositório como pacote Pi em vez da cópia.
- Serviço e dados padrão do ai-memory (Linux): `~/.local/share/ai-memory`, unidade `~/.config/systemd/user/ai-memory.service`; o setup é idempotente e reaplicar `make sync`/`make sync-local` não duplica entradas. Detalhes oficiais: `ai-memory --help` e o repositório do projeto.

## ponytail (pacote oficial do Pi via `make sync`/`make sync-local`)

O [DietrichGebert/ponytail](https://github.com/DietrichGebert/ponytail) não é vendorizado neste repositório; ele é instalado/atualizado como pacote oficial do Pi durante o `make sync` e o `make sync-local`:

- O script usa `pi install git:github.com/DietrichGebert/ponytail` quando o pacote não está registrado e `pi update git:github.com/DietrichGebert/ponytail` quando já está; o Pi clona o repositório em `<agent-dir>/git/github.com/DietrichGebert/ponytail`. Se o update falhar (sem rede ou falha no git), emite aviso e mantém a versão instalada.
- Se a entrada npm legada `npm:@dietrichgebert/ponytail` ainda existir em `settings.json`, ela é removida com `pi remove` depois de o fonte oficial estar registrado, para evitar extensão/skills duplicadas; demais pacotes não são tocados.
- O pacote fornece a extensão do Pi (`pi-extension/index.js`), as skills de estilo enxuto e os comandos `/ponytail [lite|full|ultra|off]`, `/ponytail-review`, `/ponytail-audit`, `/ponytail-debt`, `/ponytail-gain` e `/ponytail-task-to-pr`. Por padrão o modo ativo é `full`; ajuste por sessão com `/ponytail` ou globalmente com `PONYTAIL_DEFAULT_MODE`/`~/.config/ponytail/config.json`.
- O `make sync-local` também instala/atualiza o ponytail; a diferença é que ele registra o clone do repositório como pacote Pi em vez da cópia. A instalação/atualização oficial requer `git` e, para atualizar, rede.
- Evidência resumida: o benchmark do autor (Opus 5.5, Claude Code, 39 tarefas) mostra menos linhas/tokens/custo/tempo com testes e checagens de segurança equivalentes; benchmarks independentes citados pelo projeto indicam menor volume de código, mas possível corte de tratamento de entradas inválidas em parte das tarefas e maior custo de processo em tarefas longas de implementação forçada. Por isso o estilo deve ser combinado com revisão e testes.

## pi-web-access (pacote Pi via `make sync`/`make sync-local`)

O [nicobailon/pi-web-access](https://github.com/nicobailon/pi-web-access) não é vendorizado neste repositório; ele é instalado/atualizado como pacote Pi durante o `make sync` e o `make sync-local`:

- O script usa `pi install npm:pi-web-access` quando o pacote não está registrado e `pi update npm:pi-web-access` quando já está; o Pi instala em `<agent-dir>/npm/node_modules/pi-web-access` e a extensão em `dist/`. Se o update falhar (sem rede ou falha no npm), emite aviso e mantém a versão instalada.
- Fornece `web_search`, `fetch_content` e `source_check`. Sem `web-search.json`, a busca usa o MCP keyless da Exa (a query sai para a Exa); provedores pagos opcionais ficam em `~/.pi/agent/web-search.json`.
- Os perfis de subagente incluem `web_search`; o filho sob `--no-extensions` carrega explicitamente `<agent-dir>/npm/node_modules/pi-web-access/dist` via `getToolExtensionPath` em `pi/subagents/index.ts` (extensão local em `<agent-dir>/extensions/web-search/index.ts` tem prioridade).
- O `web_fetch` do pacote continua disponível como fetch direto (Readability/Turndown/PDF/Jina) e convive com o `fetch_content` do `pi-web-access`.

## Fontes e licenças

- `ask-user-question.ts`, `web-fetch.ts`: port MIT de `amosblomqvist/pi-config` (comentários de origem no topo).
- `pi/subagents/`: port MIT de `amosblomqvist/pi-interactive-subagents`; licença em `pi/subagents/LICENSE`.
- `guard`/`quota`/`browser`/`subagents` e demais arquivos vieram do repositório local `agents-config`; a nomenclatura do projeto foi padronizada em `pi-code` e a superfície voltada ao modelo está em inglês/padrão pi-code.
- Limites: o harness não é um sandbox de segurança; o `browser/` depende de extensão Chrome carregada manualmente; `web_fetch`/`web_search`/`quota` dependem de rede; o backend `claude` do subagents é opcional e externo.
