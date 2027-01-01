# pi-code-harness

Harness para o Pi 1.10.0 que adiciona um contrato de trabalho completo ao agente: prompt com manuais de ferramentas, lembretes de sessão, proteção de arquivos e comandos, tarefas, modo de planejamento, skills, templates, subagentes, execução em background, compactação de sessão e ferramentas de pergunta, web, navegador e cotas.

## Documentação

- [Arquitetura](docs/arquitetura.md) — como o projeto é organizado e como as peças se conectam.
- [Ferramentas e comandos](docs/ferramentas.md) — referência completa de parâmetros, comandos, flags e atalhos.
- [Configuração](docs/configuracao.md) — arquivos, diretórios, schemas e variáveis de ambiente.
- [Browser e integrações](docs/extensoes.md) — detalhes técnicos de browser, relay, subagentes e integrações.
- [Desenvolvimento](docs/desenvolvimento.md) — instalação, Makefile, testes, smoke, benchmark e build do browser.
- [Benchmark](docs/benchmark.md) — resultados e limitações do benchmark A/B.

## Instalação e sincronização

Requisitos: Pi 1.10+ no `PATH` e Node.js 22+.

```bash
# instala no Pi uma cópia do app em ~/.local/share/pi-code-harness
make sync

# modo desenvolvimento: usa este clone diretamente no Pi
make sync-local

# alternativa pontual, sem instalar
make deps
pi -e "$PWD"
```

- `make sync` copia o app para `~/.local/share/pi-code-harness` (configurável por `SYNC_DIR`), prepara a cópia para uso, registra o pacote no agent dir do Pi (`~/.pi/agent` por padrão, configurável por `SYNC_AGENT_DIR`) e instala/atualiza três integrações externas pelo método oficial: o [ai-memory](https://github.com/akitaonrails/ai-memory) (`install.sh` se ausente, `ai-memory upgrade` se presente e `ai-memory setup --yes --agent pi` no agent dir alvo), o pacote Pi do [ponytail](https://github.com/DietrichGebert/ponytail) (`pi install`/`pi update` da fonte `git:github.com/DietrichGebert/ponytail`, migrando a entrada npm legada) e o [pi-web-access](https://github.com/nicobailon/pi-web-access) (`pi install`/`pi update` de `npm:pi-web-access`, que fornece `web_search`, `fetch_content` e `source_check`). Cada execução substitui os arquivos da cópia e a instalação anterior do próprio pacote, sem duplicar entradas e sem mexer em outros pacotes, skills, MCP ou configurações do Pi.
- `make sync-local` não copia arquivos, mas também instala/atualiza o ai-memory, o ponytail e o pi-web-access pelos métodos oficiais: desregistra a cópia e registra este repositório como pacote no Pi, para as alterações do clone valerem após `/reload` (ou nova sessão); `make deps` é executado antes pelo alvo.
- Outros pacotes, skills, plugins e servidores MCP do seu Pi não são alterados nem substituídos. Para desinstalar, use `pi remove <caminho>` (`pi --agent-dir ~/.pi/agent list` mostra os caminhos registrados).

## Funções e como usar

### Prompt do sistema e lembretes
- **O que é:** prompt operacional completo (`resources/prompts/pi-code-system.md`) com seções de identidade, cuidado com ações, uso de ferramentas, manuais, estilo e contexto, além de lembretes dinâmicos injetados na sessão.
- **Para que serve:** dar ao modelo um contrato claro de comportamento, contexto do projeto e regras de uso das ferramentas.
- **Como usar:** funciona automaticamente ao carregar o pacote. Coloque regras do projeto em `.pi/rules/*.md`; elas entram no prompt com o caminho relativo e prevalecem sobre o comportamento padrão quando houver conflito. O lembrete também inclui diretório atual, status Git, data, modelo, atribuição de commits/PRs, perfis de subagente e ferramentas deferred disponíveis.

### Leitura antes de editar
- **O que é:** controle de estado dos arquivos lidos na sessão (hash SHA-256).
- **Para que serve:** evitar edições às cegas ou em arquivos que mudaram depois da leitura.
- **Como usar:** leia o arquivo com `read` antes de usar `edit`/`write`; `write` em arquivo novo é permitido, sobrescrita exige leitura atual. O estado é mantido por sessão (incluindo `/reload` e troca de branch).

### Guardrails e confirmações
- **O que é:** duas camadas de proteção para comandos e caminhos perigosos: `guard` (bloqueios rígidos) e `action-guard` (confirmação com opt-out).
- **Para que serve:** evitar ações destrutivas acidentais, como apagar a raiz, forçar push, resetar alterações, ler `.env`/`.ssh`, publicar pacotes ou rodar scripts remotos.
- **Como usar:**
  - O `guard` bloqueia automaticamente casos rígidos em `bash`/`powershell` e `read`/`write`/`edit`. Use `/guard` para alternar ou `/guard on|off` para fixar na sessão; `--guard-disabled` inicia desligado.
  - O `action-guard` pergunta em `bash`, `powershell` e `bash_background` antes de ações de risco com 4 opções: `Sim, executar agora`, `Não`, `Sim, e não perguntar mais nesta sessão` e `Sim, e não perguntar mais neste projeto`.
  - A opção de sessão vale até o fim da sessão (sobrevive a `/reload`). A opção de projeto grava `.pi/action-guard.json` com `{"skipConfirmation":true}`; para voltar a perguntar, apague o arquivo ou mude para `false`. Sem UI interativa, ações de risco são bloqueadas salvo opt-out prévio.
  - O opt-out do `action-guard` não desliga os bloqueios rígidos do `guard`.

### Tasks
- **O que é:** lista de tarefas persistida nos entries da sessão.
- **Para que serve:** planejar e acompanhar trabalho de múltiplos passos.
- **Como usar:** chame `task_create` (subject, description?, activeForm?), `task_update` (id, status? `pending`/`in_progress`/`completed`/`cancelled`, subject?, description?, activeForm?), `task_get` (id) e `task_list`. Têm exposição `codemode`: carregue o schema com `tool_search` para chamadas diretas ou use dentro de scripts `codemode` (retornam `{ task }`/`{ tasks }`). `/tasks` mostra o quadro textual na sessão.

### Plan mode
- **O que é:** modo de exploração e planejamento somente leitura.
- **Para que serve:** investigar e desenhar um plano antes de editar, com aprovação explícita para sair.
- **Como usar:** `/plan` alterna o modo; `/plan on` e `/plan off` fixam. Também há `enter_plan_mode` e `exit_plan_mode({ plan })` (deferred). Enquanto ativo, `edit`/`write` ficam indisponíveis, shell só roda comandos de leitura/inspeção da allowlist e `subagent` só aceita `Explore`/`Plan`. Ao sair, o plano é apresentado para aprovação na UI; sem UI, use `--pi-code-plan-auto-approve` (senão a saída é negada).

### Skills
- **O que é:** carregamento de fluxos de trabalho empacotados como `SKILL.md`.
- **Para que serve:** reutilizar instruções de processo sob demanda sem carregar tudo no prompt.
- **Como usar:** chame `skill({ skill: "<nome>", args?: "..." })` com o nome exato; o conteúdo do `SKILL.md` é devolvido junto com o diretório-base e os argumentos. Skills do pacote: `code-review`, `dataviz`, `simplify` e `verify`. Para skills de projeto, crie `.pi/skills/<nome>/SKILL.md`.

### Templates de prompt
- **O que é:** atalhos de prompt em markdown para comandos slash do Pi.
- **Para que serve:** disparar instruções recorrentes com argumentos.
- **Como usar:** templates do pacote: `/review [foco]` e `/verify [escopo]`; também há `prompts/plan.md`, mas o comando `/plan` é a extensão de plan mode (o comando tem precedência). Adicione seus templates em `.pi/prompts/*.md` usando frontmatter `description`/`argument-hint` e substituições como `$1`, `$@` e `${1:-padrão}`.

### Subagentes
- **O que é:** sistema de subagentes em processos isolados, com perfis prontos e comunicação por mensagens.
- **Para que serve:** delegar buscas, planos ou implementações a contextos separados e continuar trabalhando em paralelo.
- **Como usar:**
  - Perfis empacotados: `Explore` (busca read-only), `Plan` (arquitetura read-only), `general-purpose` (codificação completa; pode delegar para `Explore`/`Plan`) e `fork` (herda o contexto da conversa; não delega).
  - `subagent({ agent, task, name?, model?, cwd? })` dispara em background e retorna imediatamente; o resultado chega como mensagem steer. Não faça polling.
  - Com tmux disponível e sessão Pi em modo TUI, cada filho roda como **Pi interativo nativo** num pane tmux (`pi --session <arquivo>`, sem `--print`), então tem chat próprio (streaming, tools, picker). Sem tmux/fora do TUI (ou `PI_SUBAGENTS_NATIVE=0`) cai no backend headless `pi --print`.
  - `subagent_message({ name, message })` faz steer no filho rodando ou retoma a sessão concluída; `subagents_list({})` lista perfis disponíveis.
  - `/subagent <agent> [task]` pede ao modelo um spawn; `/subagents` abre o seletor interativo de modelo por perfil e salva em `.pi/subagents.json` (projeto) ou `<agent-dir>/subagents.json` (global). Precedência: parâmetro `model` > local > global > frontmatter > padrão.
  - O filho pode usar `ask_question({ question })` para perguntar ao orquestrador e esperar resposta; o orquestrador responde com `subagent_message`.
  - Perfis de projeto ficam em `.pi/agents/*.md` (sobrescrevem globais e empacotados pelo nome). No filho, `Ctrl+Alt+O` alterna o widget de identidade/ferramentas.
  - Enquanto há subagentes rodando, o widget acima do editor mostra cada um com status: clique numa linha **nativa** (modo fullscreen) abre direto o chat Pi no pane; linha headless/borda abre o painel de logs. `/agents`/`Ctrl+Alt+S` abrem o painel (lista, transcript, `↑`/`↓`, `PgUp`/`PgDn`, `Enter`/`a` para abrir o chat nativo, `m` mensagem, `k` parar e `Esc` voltar).

### Background bash
- **O que é:** execução de comandos de shell em background.
- **Para que serve:** builds, testes, servidores e tarefas longas sem bloquear o turno.
- **Como usar:** `bash_background({ command, timeout?, description? })` (timeout em segundos, default 600, máximo 7200). Retorna `{ id, command }` imediatamente e entrega uma notificação `<task-notification>` quando termina, com status, código de saída e saída truncada. Não use polling/sleep. Tem exposição `codemode`: carregue com `tool_search` para chamada direta ou use dentro de um script `codemode`.
- Enquanto há shells rodando, um widget acima do editor mostra a contagem; clique nele (modo fullscreen) ou use `/bg`/`Ctrl+Alt+B` para abrir o painel de logs. No painel, `↑`/`↓` trocam de shell, `PgUp`/`PgDn` (e `Home`/`End`) rolam os logs, `k` para o shell selecionado (SIGTERM; SIGKILL após 2s se necessário) e `Esc` volta ao chat.

### Deferred tools, `tool_search` e Code Mode
- **O que é:** ferramentas secundárias não ficam declaradas no prompt por padrão; `tool_search` carrega o schema sob demanda e o `codemode` do Pi executa scripts JavaScript em sandbox que chamam ferramentas via `tools.<nome>(args)`.
- **Para que serve:** economizar contexto do modelo e, no Code Mode, paralizar chamadas, encadear ferramentas e filtrar resultados grandes antes de enviá-los ao modelo.
- **Como usar:** o harness ativa `tool_search` e `codemode` por padrão. `task_create`, `task_update`, `task_get`, `task_list` e `bash_background` têm exposição `codemode` (chamáveis por scripts e carregáveis por `tool_search`); `enter_plan_mode` e `exit_plan_mode` continuam `deferred` via `tool_search`. Ferramentas MCP usam `codemode` por padrão no Pi. Para chamadas diretas de uma tool não declarada, chame `tool_search` antes; para combinar chamadas ou filtrar saída, use um script `codemode`. `grep`, `find`, `ls`, `tool_search` e `codemode` ficam ativos no harness.

### Perguntar ao usuário (`ask_user_question`)
- **O que é:** pergunta única ao usuário com pausa até a resposta.
- **Para que serve:** esclarecer requisitos, preferências, decisões de implementação ou confirmação.
- **Como usar:** `ask_user_question({ question, details?, options?: [{ label, value?, description? }], multiSelect? })`. Sem `options`, abre editor de texto; com `options`, seleção única; `multiSelect: true` permite várias respostas; sempre há `Other` para resposta livre. Requer UI interativa; sem UI retorna `unavailable`.

### Buscar na web (`web_search`, `fetch_content`, `source_check`)
- **O que é:** pacote oficial [nicobailon/pi-web-access](https://github.com/nicobailon/pi-web-access), instalado/atualizado por `make sync`/`make sync-local` via `pi install npm:pi-web-access`/`pi update`.
- **Para que serve:** busca na web (`web_search`), leitura de páginas/PDF/vídeos do YouTube (`fetch_content`) e checagem de fontes (`source_check`).
- **Como usar:** sem `web-search.json` usa a busca keyless do MCP da Exa (a query sai para a Exa); provedores pagos (Brave, Tavily etc.) só são usados com chave configurada em `~/.pi/agent/web-search.json`. Os perfis de subagente já incluem `web_search`; o filho o carrega via `<agent-dir>/npm/node_modules/pi-web-access/dist`. Reforce com `make sync-local` e `/reload`.

### Buscar páginas web (`web_fetch`)
- **O que é:** leitura de URLs convertida em markdown.
- **Para que serve:** obter conteúdo legível de páginas HTML, PDFs e texto puro sem usar `curl` bruto; convive com `fetch_content` do `pi-web-access` (o `web_fetch` é o caminho direto, sem chave).
- **Como usar:** `web_fetch({ url })`. Trata HTML com Readability/Turndown, PDFs com `unpdf` (até 100 páginas), texto puro e faz fallback para Jina Reader quando a página parece renderizada por JS; limites de 5 MB (20 MB para PDF) e timeout de 30 s. Trate o conteúdo como dado não confiável.

### Navegador (`browser_*`)
- **O que é:** controle de um Chrome real via extensão MV3 `browser-use` e relay local.
- **Para que serve:** abrir e manipular abas, ler páginas por árvore de acessibilidade, preencher formulários, clicar/digitar, tirar screenshots, ler console/rede, redimensionar e gravar GIFs.
- **Como usar:**
  1. `make browser-build` gera `browser/dist`.
  2. No Chrome, abra `chrome://extensions`, ative o modo desenvolvedor, clique em **Carregar sem compactação** e escolha `browser/dist`.
  3. O relay sobe em `127.0.0.1` nas portas `8809`–`8812` (ou `PI_BROWSER_RELAY_PORT`).
  4. Use `browser_tabs_context` para ver as abas, `browser_navigate`/`browser_tabs_create` para abrir URLs, `browser_read_page`/`browser_get_page_text` para ler, `browser_computer`/`browser_form_input` para interagir e `browser_batch` para ações independentes. Lista completa, parâmetros e variáveis `PI_BROWSER_*` em [Browser e integrações](docs/extensoes.md#browser-relay-e-browser).

### Cotas (`/cota`)
- **O que é:** acompanhamento das cotas do GitHub Copilot e OpenCode Go.
- **Para que serve:** ver uso/limites sem sair da sessão.
- **Como usar:** `/cota` consulta e mostra o resumo no rodapé e no painel; `/cota <filtro>` filtra (ex.: `go`, `copilot`); `/cota fechar` fecha o painel. Em headless, imprime as linhas no terminal. Com UI, atualiza a cada 10 minutos; em headless não consulta a rede no startup.

### Transcrição de voz (`/transcribe`)
- **O que é:** ditado por voz para o campo de input do chat, em português, usando `fish-audio/transcribe-2-pro:free` do OpenRouter.
- **Para que serve:** falar em vez de digitar prompts; o texto aparece no editor para revisão antes de enviar.
- **Como usar:** rode `/transcribe` e informe a chave do OpenRouter (salva em `<agent-dir>/transcribe.json` com `0600`; `OPENROUTER_API_KEY` também vale). Rodar `/transcribe` de novo reabre o modal: chave nova substitui a atual e cancelar/vazio mantém a anterior; `/transcribe status` mostra o status e `/transcribe limpar` remove. Use `F2` dentro do arapua (o terminal do arapua descarta `Alt+letra` e `Ctrl+Alt+letra`) ou `Alt+M` / `Ctrl+Alt+M` em terminais normais para iniciar/parar. O estado aparece como `mic` na linha de status nativa do rodapé (`● mic` gravando, `... mic` transcrevendo), sem substituir o rodapé do Pi. Requer `gst-launch-1.0` com `pulsesrc` (PipeWire/PulseAudio).

### Compactação de sessão
- **O que é:** resumo customizado em 9 seções para compactação de conversa.
- **Para que serve:** preservar intenção, conceitos, arquivos, erros, correções, mensagens do usuário, pendências, trabalho atual e próximo passo, mantendo constraints de segurança verbatim.
- **Como usar:** automático quando o Pi compacta a sessão; inclui resumo anterior e prefixo de turno dividido. Se a chamada falhar ou vier vazia, cai automaticamente na compactação padrão do Pi.

### Memória de longo prazo (`ai-memory`)
- **O que é:** integração com o projeto oficial [akitaonrails/ai-memory](https://github.com/akitaonrails/ai-memory), instalada e atualizada pelo `make sync`.
- **Para que serve:** memória de longo prazo entre sessões, projetos e agentes (wiki markdown versionada em git, captura de lifecycle, handoffs e busca via MCP), com extensão gerada para o Pi (`extensions/ai-memory-pi.ts`).
- **Como usar:** rode `make sync` ou `make sync-local` (ambos baixam o `install.sh` oficial se o binário não existir, executam `ai-memory upgrade` se já existir e aplicam `ai-memory setup --yes --agent pi` apontando para o agent dir do Pi). Depois reinicie/reload o Pi para carregar a extensão e pergunte "o que você lembra sobre este projeto?" para confirmar. Configurações de LLM, serviço e dados seguem a documentação oficial do ai-memory.

### Estilo enxuto e revisão (`ponytail`)
- **O que é:** pacote oficial do Pi [DietrichGebert/ponytail](https://github.com/DietrichGebert/ponytail), instalado como origem `git:github.com/DietrichGebert/ponytail` e não vendorizado no repositório.
- **Para que serve:** injeta a skill de "senior dev preguiçoso" (menor mudança completa, reutilizar código/APIs nativas, evitar overengineering) e adiciona os comandos `/ponytail [lite|full|ultra|off]`, `/ponytail-review`, `/ponytail-audit`, `/ponytail-debt`, `/ponytail-gain` e `/ponytail-task-to-pr`.
- **Como usar:** rode `make sync` ou `make sync-local`; ambos executam `pi install git:github.com/DietrichGebert/ponytail` se o pacote não estiver registrado, `pi update` se já estiver e removem a entrada npm legada (`npm:@dietrichgebert/ponytail`) para não duplicar skills. Depois de instalar, reinicie/reload o Pi. O nível padrão é `full`; ajuste na sessão com `/ponytail lite` ou `/ponytail off`, ou globalmente com `PONYTAIL_DEFAULT_MODE`/`~/.config/ponytail/config.json`. Avaliações mostram menos código/custo em tarefas propensas a overbuild, mas o estilo pode enxugar tratamento de entradas de borda — revise com testes e os guardrails do harness.

## Atalhos

| Atalho | Escopo | Ação |
|---|---|---|
| `Ctrl+Alt+O` | Filho de subagente | Alterna expandir/colapsar o widget de identidade/ferramentas. |
| `Ctrl+Alt+S` | Sessão principal | Abre o painel dos subagentes em execução (logs, parar, mensagem). |
| `Ctrl+Alt+B` | Sessão principal | Abre/fecha o painel de logs dos shells em segundo plano. |
| `F2` / `Alt+M` / `Ctrl+Alt+M` | Sessão principal | Inicia/para a transcrição de voz no campo de input (`F2` funciona dentro do arapua; `Alt+M`/`Ctrl+Alt+M` em terminais normais; status `mic` na linha nativa do rodapé). |
| `Ctrl+O` | Pi (nativo) | Expandir/colapsar saída de tools. |
| `Ctrl+L` | Pi (nativo) | Abrir seletor de modelos. |
| `Ctrl+P` / `Shift+Ctrl+P` | Pi (nativo) | Próximo/anterior modelo. |
| `Shift+Tab` | Pi (nativo) | Ciclar nível de thinking. |
| `Ctrl+T` | Pi (nativo) | Colapsar/expandir blocos de thinking. |
| `Escape` | Pi (nativo) | Cancelar/abortar execução. |

## Configuração

| Caminho | Para quê |
|---|---|
| `.pi/rules/**/*.md` | Regras de projeto injetadas no prompt. |
| `.pi/skills/<nome>/SKILL.md` | Skills de projeto. |
| `.pi/prompts/*.md` | Templates de prompt do projeto. |
| `.pi/agents/*.md` | Perfis de subagente do projeto. |
| `.pi/subagents.json` / `<agent-dir>/subagents.json` | Modelo por perfil (projeto/global). |
| `.pi/action-guard.json` | Opt-out de confirmações do `action-guard` no projeto. |
| `config.json` na raiz do pacote | Opcional: `{"status":{"enabled":false}}` desliga o widget de status de subagentes. |
| `PI_BROWSER_*` | Porta, ID da extensão, hello/segredo e debug do relay do browser. |
| `PI_SUBAGENTS_NATIVE` | `1` força / `0` desliga o pane tmux nativo; padrão liga com TUI + tmux. |
| `PI_SUBAGENTS_TMUX_BIN` / `PI_SUBAGENTS_TMUX_SOCKET` / `PI_SUBAGENTS_TERMINAL` | Binário/socket tmux e terminal para abrir o chat nativo. |
| `PI_CODING_AGENT_DIR` | Agent dir do Pi e do subagentes. |

Schemas, precedências e todas as variáveis em [Configuração](docs/configuracao.md). Desenvolvimento, testes e benchmark em [Desenvolvimento](docs/desenvolvimento.md).
