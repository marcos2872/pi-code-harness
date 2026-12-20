# Benchmark harness Pi vs Claude Code-style

- Data: 2026-12-20T13:58:10Z
- Modelo: opencode-go/deepseek-v4.1-flash
- Agent dir isolado, sem pacotes globais; harness = `pi -e /home/marcos/Projetos/pi-claude/src/index.ts`

| Tarefa | Config | Testes depois | Exit | Tempo (s) | Diff |
|---|---|---|---:|---:|---|
| A-bug | baseline | pass | 0 | 7 |  1 file changed, 1 insertion(+), 1 deletion(-) |
| A-bug | harness | pass | 0 | 7 |  1 file changed, 1 insertion(+), 1 deletion(-) |
| B-slugify | baseline | pass | 0 | 9 |  1 file changed, 7 insertions(+), 1 deletion(-) |
| B-slugify | harness | pass | 0 | 11 |  1 file changed, 6 insertions(+), 1 deletion(-) |
| C-validate | baseline | pass | 0 | 14 |  2 files changed, 47 insertions(+), 2 deletions(-) |
| C-validate | harness | pass | 0 | 19 |  2 files changed, 41 insertions(+), 2 deletions(-) |

## Leitura e limitações

- As 3 tarefas fixture são pequenas e fáceis para o `deepseek-v4.1-flash`; baseline e harness passaram nos testes em todas elas. O harness não piorou nenhum caso e o tempo ficou na mesma ordem (leve custo extra nas tarefas B e C pelo prompt/verificação mais longo).
- O benchmark mede resultado final (testes passando e execução do Pi), não a qualidade do processo (número de turnos, uso de `task_*`, precisão de leitura antes de editar). Para detectar ganho comportamental será preciso uma tarefa maior ou um log de trajetória (tokens/turns/ferramentas usadas).
- O agent dir foi isolado com apenas `auth.json`, `models-store.json` e settings mínimos; o harness rodou via `-e src/index.ts`, sem pacotes globais do usuário, garantindo comparação justa com o Pi padrão.
- Como o harness usa o mesmo modelo e as mesmas ferramentas nativas do Pi, o ganho esperado depende de modelos mais fracos seguirem melhor o contrato/prompt e dos mecanismos de enforcement (read-before-edit, plan mode, reminders, compactação) em tarefas mais longas — não necessariamente de tempo de execução.
