# Benchmark harness Pi vs Claude Code-style

- Data: 2026-12-20T14:52:31Z
- Modelo: opencode-go/deepseek-v4.1-flash
- Agent dir isolado, sem pacotes globais; harness = `pi -e /home/marcos/Projetos/pi-claude` (pacote completo: harness + extensões vendorizadas)

| Tarefa | Config | Testes depois | Exit | Tempo (s) | Diff |
|---|---|---|---:|---:|---|
| A-bug | baseline | pass | 0 | 15 |  1 file changed, 1 insertion(+), 1 deletion(-) |
| A-bug | harness | pass | 0 | 8 |  1 file changed, 1 insertion(+), 1 deletion(-) |
| B-slugify | baseline | pass | 0 | 16 |  1 file changed, 6 insertions(+), 1 deletion(-) |
| B-slugify | harness | pass | 0 | 22 |  1 file changed, 6 insertions(+), 1 deletion(-) |
| C-validate | baseline | pass | 0 | 18 |  2 files changed, 31 insertions(+), 4 deletions(-) |
| C-validate | harness | pass | 0 | 14 |  2 files changed, 36 insertions(+), 3 deletions(-) |

## Leitura e limitações

- As 6 execuções passaram (baseline e harness nas 3 tarefas fixture), sem regressão; o harness agora carrega o pacote inteiro via `pi -e /home/marcos/Projetos/pi-claude` (harness + extensões vendorizadas: `ask_user_question`, `web_fetch`, `browser_*`, `/cota`, `guard` e `subagents`).
- Tempos ficaram na mesma ordem de grandeza (A: 15s baseline × 8s harness; B: 16s × 22s; C: 18s × 14s), sem custo de rede no startup: o `quota` só consulta rede com UI/sob demanda e o relay do browser não bloqueia o carregamento.
- O baseline roda sem extensões; o harness inclui o prompt/manual maior, lembretes, guardrails, perfis unificados e as skills/prompts do pacote. O benchmark mede resultado final (testes passando e execução do Pi), não a qualidade do processo (turnos, tokens, uso de `task_*`, leitura antes de editar); para detectar ganho comportamental é preciso tarefa maior ou log de trajetória.
- O agent dir foi isolado com apenas `auth.json`, `models-store.json` e settings mínimos, garantindo comparação justa com o Pi padrão; o comando do harness está registrado no topo da tabela.
