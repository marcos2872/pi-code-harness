import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { visibleWidth } from "@earendil-works/pi-tui";
import {
  MAX_PANEL_HISTORY,
  SubagentPanel,
  type SubagentPanelController,
  type SubagentPanelItem,
} from "./panel.ts";
import { createStatusState, observeStatus, type SubagentStatusState } from "./status.ts";
import { fakeTheme, DOWN, UP, ESCAPE, ENTER } from "../../tests/helpers/extension-harness.ts";

const PAGE_UP = "\x1b[5~";
const PAGE_DOWN = "\x1b[6~";
const HOME = "\x1b[H";
const END = "\x1b[F";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "subagents-panel-"));
}

function activeStatus(startOffsetMs = 5_000): SubagentStatusState {
  const now = Date.now();
  let state = createStatusState({ source: "pi", startTimeMs: now - startOffsetMs });
  state = observeStatus(
    state,
    {
      snapshot: "present",
      updatedAt: now,
      sequence: 1,
      phase: "active",
      active: true,
      activeScope: "tool",
      activeSince: now - 3_000,
      latestEvent: "tool_execution_start",
      activityLabel: "bash",
    },
    now,
  );
  return state;
}

function waitingStatus(): SubagentStatusState {
  const now = Date.now();
  let state = createStatusState({ source: "pi", startTimeMs: now - 5_000 });
  state = observeStatus(
    state,
    {
      snapshot: "present",
      updatedAt: now,
      sequence: 1,
      phase: "waiting",
      waitingSince: now - 2_000,
      latestEvent: "ask_question",
    },
    now,
  );
  return state;
}

function stalledStatus(): SubagentStatusState {
  const now = Date.now();
  const state = createStatusState({ source: "pi", startTimeMs: now - 120_000 });
  return {
    ...state,
    firstObservationAtMs: now - 120_000,
    snapshotState: "missing",
    snapshotProblemSinceMs: now - 120_000,
  };
}

function startingStatus(): SubagentStatusState {
  const now = Date.now();
  const state = createStatusState({ source: "pi", startTimeMs: now - 5_000 });
  return { ...state, firstObservationAtMs: now };
}

function makeItem(overrides: Partial<SubagentPanelItem> = {}): SubagentPanelItem {
  const startTime = overrides.startTime ?? Date.now() - 5_000;
  return {
    id: "a1",
    name: "worker",
    agent: "Explore",
    task: "do work",
    startTime,
    sessionFile: overrides.sessionFile ?? "/tmp/does-not-exist-session.jsonl",
    statusState: activeStatus(),
    activity: {
      version: 1,
      runningChildId: overrides.id ?? "a1",
      createdAt: startTime,
      updatedAt: Date.now(),
      sequence: 2,
      latestEvent: "tool_execution_start",
      phase: "active",
      agentActive: true,
      turnActive: true,
      providerActive: false,
      toolActive: true,
      activeScope: "tool",
      activeSince: Date.now() - 2_000,
      turnIndex: 1,
      toolName: "bash",
    },
    stopRequested: false,
    ...overrides,
  };
}

function sessionFile(dir: string, name: string, entries: unknown[]): string {
  const file = join(dir, name);
  writeFileSync(
    file,
    JSON.stringify({ type: "session", version: 3, id: name, timestamp: "2026-01-01T00:00:00.000Z", cwd: "/tmp" }) +
      "\n" +
      entries.map((entry) => JSON.stringify(entry) + "\n").join(""),
    "utf8",
  );
  return file;
}

function makeHarness(items: SubagentPanelItem[], options: { rows?: number; initialId?: string } = {}) {
  const state = {
    items: items.map((item) => ({ ...item })),
    sent: [] as Array<{ id: string; message: string }>,
    stopped: [] as string[],
    sendResult: undefined as { ok: true } | { error: string } | undefined,
    stopAllowed: true,
    opened: [] as string[],
    openChatResult: undefined as { ok: true } | { error: string } | undefined,
  };
  const controller: SubagentPanelController = {
    list: () => state.items.map((item) => ({ ...item })),
    sendMessage: (id, message) => {
      state.sent.push({ id, message });
      return state.sendResult ?? { ok: true };
    },
    stop: (id) => {
      state.stopped.push(id);
      if (state.stopAllowed) {
        const item = state.items.find((entry) => entry.id === id);
        if (item) item.stopRequested = true;
      }
      return state.stopAllowed;
    },
    openChat: (id) => {
      state.opened.push(id);
      return state.openChatResult ?? { ok: true };
    },
  };
  let renders = 0;
  const tui = {
    terminal: { rows: options.rows ?? 24 },
    requestRender: () => {
      renders += 1;
    },
  };
  let doneCalls = 0;
  const panel = new SubagentPanel(
    tui,
    fakeTheme,
    controller,
    () => {
      doneCalls += 1;
    },
    options.initialId,
  );
  return {
    panel,
    state,
    renders: () => renders,
    doneCalls: () => doneCalls,
    controller,
  };
}

test("painel lista vários subagentes com status e transcript do selecionado", () => {
  const dir = tempDir();
  try {
    const fileA = sessionFile(dir, "a.jsonl", [
      { type: "message", message: { role: "user", content: "tarefa A" } },
      { type: "message", message: { role: "assistant", content: [{ type: "text", text: "resposta A" }] } },
    ]);
    const fileB = sessionFile(dir, "b.jsonl", [
      { type: "message", message: { role: "user", content: "tarefa B" } },
      {
        type: "message",
        message: {
          role: "assistant",
          content: [{ type: "toolCall", name: "bash", arguments: { command: "ls -la" } }],
        },
      },
      {
        type: "message",
        message: { role: "toolResult", toolName: "bash", content: [{ type: "text", text: "arquivo.txt" }] },
      },
    ]);
    const items = [
      makeItem({ id: "a", name: "alpha", agent: "Explore", sessionFile: fileA }),
      makeItem({ id: "b", name: "beta", agent: "Plan", sessionFile: fileB }),
      makeItem({ id: "c", name: "gamma", sessionFile: "/tmp/missing-c.jsonl", statusState: waitingStatus() }),
      makeItem({ id: "d", name: "delta", sessionFile: "/tmp/missing-d.jsonl", statusState: stalledStatus() }),
      makeItem({ id: "e", name: "epsilon", sessionFile: "/tmp/missing-e.jsonl", statusState: startingStatus() }),
    ];
    const { panel, state } = makeHarness(items);
    try {
      let text = panel.render(80).join("\n");
      assert.match(text, /Subagents/);
      assert.match(text, /5 rodando · 5 total/);
      assert.match(text, /alpha/);
      assert.match(text, /beta/);
      assert.match(text, /gamma/);
      assert.match(text, /delta/);
      assert.match(text, /epsilon/);
      assert.match(text, /ativa · bash/);
      assert.match(text, /aguardando/);
      assert.match(text, /stalled/);
      assert.match(text, /iniciando/);
      assert.match(text, /ativa · bash/);
      assert.match(text, /turno 2/);
      assert.match(text, /atualizado há/);
      assert.match(text, /sessão ainda sem mensagens|sem mensagens/);

      panel.handleInput(UP);
      panel.handleInput(UP);
      panel.handleInput(UP);
      panel.handleInput(UP);
      text = panel.render(80).join("\n");
      assert.match(text, /tarefa A/);
      assert.match(text, /resposta A/);
      assert.doesNotMatch(text, /tarefa B/);

      panel.handleInput(DOWN);
      text = panel.render(80).join("\n");
      assert.match(text, /tarefa B/);
      assert.match(text, /⚙ bash · ls -la/);
      assert.match(text, /arquivo\.txt/);

      // Novo subagente entra sem mudar a seleção atual (b).
      state.items.push(makeItem({ id: "f", name: "zeta", sessionFile: "/tmp/missing-f.jsonl" }));
      state.items.reverse();
      text = panel.render(80).join("\n");
      assert.match(text, /tarefa B/);

      const narrow = panel.render(30);
      for (const line of narrow) {
        assert.ok(visibleWidth(line) <= 30, `linha larga: ${JSON.stringify(line)}`);
      }
      panel.invalidate();
      panel.render(60);
    } finally {
      panel.dispose();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("painel rola o transcript por subagente e preserva posição ao alternar", () => {
  const dir = tempDir();
  try {
    const entries = Array.from({ length: 40 }, (_, i) => ({
      type: "message",
      message: { role: "user", content: `row-${String(i).padStart(2, "0")}` },
    }));
    const fileA = sessionFile(dir, "scroll-a.jsonl", entries);
    const fileB = sessionFile(dir, "scroll-b.jsonl", [
      { type: "message", message: { role: "user", content: "outro-agente" } },
    ]);
    const { panel } = makeHarness(
      [
        makeItem({ id: "a", name: "alpha", sessionFile: fileA }),
        makeItem({ id: "b", name: "beta", sessionFile: fileB }),
      ],
      { initialId: "a" },
    );
    try {
      let text = panel.render(80).join("\n");
      assert.match(text, /row-39/);
      assert.doesNotMatch(text, /row-00/);

      panel.handleInput(PAGE_UP);
      text = panel.render(80).join("\n");
      assert.match(text, /row-17/);
      assert.doesNotMatch(text, /row-39/);

      panel.handleInput(END);
      text = panel.render(80).join("\n");
      assert.match(text, /row-39/);

      panel.handleInput(HOME);
      text = panel.render(80).join("\n");
      assert.match(text, /row-00/);

      panel.handleInput(PAGE_DOWN);
      text = panel.render(80).join("\n");
      assert.match(text, /row-11/);

      // troca para b e volta para a: a posição de a é preservada
      panel.handleInput(DOWN);
      text = panel.render(80).join("\n");
      assert.match(text, /outro-agente/);
      panel.handleInput(UP);
      text = panel.render(80).join("\n");
      assert.match(text, /row-11/);
      panel.handleInput(END);
      text = panel.render(80).join("\n");
      assert.match(text, /row-39/);
    } finally {
      panel.dispose();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("composer envia mensagem com m/Enter, cancela com Esc e trata erros", () => {
  const dir = tempDir();
  try {
    const { panel, state, doneCalls } = makeHarness([
      makeItem({ id: "a", name: "alpha", sessionFile: join(dir, "none.jsonl") }),
    ]);
    try {
      panel.handleInput("m");
      let text = panel.render(80).join("\n");
      assert.match(text, /mensagem/);
      assert.match(text, /Enter envia/);

      // vazio não envia
      panel.handleInput(ENTER);
      assert.equal(state.sent.length, 0);
      assert.match(panel.render(80).join("\n"), /Enter envia/);

      panel.handleInput("h");
      panel.handleInput("i");
      panel.handleInput("k");
      text = panel.render(80).join("\n");
      assert.match(text, /hik/);
      assert.equal(state.stopped.length, 0, "tecla k no composer digita, não para");

      panel.handleInput(ENTER);
      assert.deepEqual(state.sent, [{ id: "a", message: "hik" }]);
      text = panel.render(80).join("\n");
      assert.match(text, /Mensagem enviada para alpha/);
      assert.doesNotMatch(text, /Enter envia/);

      // Esc cancela sem fechar painel
      panel.handleInput("m");
      panel.handleInput("x");
      panel.handleInput(ESCAPE);
      assert.equal(doneCalls(), 0);
      assert.deepEqual(state.sent, [{ id: "a", message: "hik" }]);
      assert.match(panel.render(80).join("\n"), /m mensagem/);

      // erro do controller mantém composer aberto e mostra aviso
      state.sendResult = { error: "falhou envio" };
      panel.handleInput("m");
      panel.handleInput("y");
      panel.handleInput(ENTER);
      text = panel.render(80).join("\n");
      assert.match(text, /falhou envio/);
      assert.match(text, /Enter envia/);
      panel.handleInput(ESCAPE);

      // subagente finalizado: m não abre composer e avisa
      state.sendResult = undefined;
      state.items = [];
      panel.render(80);
      panel.handleInput("m");
      text = panel.render(80).join("\n");
      assert.match(text, /já terminou/);
      panel.handleInput("m");
    } finally {
      panel.dispose();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parar pelo painel chama controller, mostra parando e não repete k", () => {
  const dir = tempDir();
  try {
    const { panel, state } = makeHarness([
      makeItem({ id: "a", name: "alpha", sessionFile: join(dir, "none.jsonl") }),
    ]);
    try {
      panel.render(80);
      panel.handleInput("k");
      assert.deepEqual(state.stopped, ["a"]);
      let text = panel.render(80).join("\n");
      assert.match(text, /parando/);
      assert.doesNotMatch(text, /k parar/);
      assert.doesNotMatch(text, /m mensagem/);

      panel.handleInput("m");
      text = panel.render(80).join("\n");
      assert.match(text, /está parando/);

      panel.handleInput("k");
      assert.deepEqual(state.stopped, ["a"], "k repetido ignorado enquanto parando");

      // termina parado
      state.items = [];
      text = panel.render(80).join("\n");
      assert.match(text, /parado/);
      assert.match(text, /0 rodando · 1 total/);
      panel.handleInput("k");
      assert.deepEqual(state.stopped, ["a"]);
      text = panel.render(80).join("\n");
      assert.match(text, /já terminou/);
    } finally {
      panel.dispose();
    }

    // controller recusa o stop
    const denied = makeHarness([
      makeItem({ id: "b", name: "beta", sessionFile: join(dir, "none2.jsonl") }),
    ]);
    denied.state.stopAllowed = false;
    try {
      denied.panel.render(80);
      denied.panel.handleInput("k");
      assert.deepEqual(denied.state.stopped, ["b"]);
      assert.match(denied.panel.render(80).join("\n"), /Não foi possível parar/);
    } finally {
      denied.panel.dispose();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("painel vazio, fallback de seleção, histórico e Claude", async () => {
  const dir = tempDir();
  try {
    // vazio + Esc
    const empty = makeHarness([]);
    try {
      const text = empty.panel.render(80).join("\n");
      assert.match(text, /Nenhum subagente rodando/);
      assert.match(text, /Esc volta/);
      empty.panel.handleInput(UP);
      empty.panel.handleInput("k");
      empty.panel.handleInput("m");
      empty.panel.handleInput(ESCAPE);
      assert.equal(empty.doneCalls(), 1);

      // novo agente aparece depois e vira seleção fallback
      empty.state.items.push(makeItem({ id: "new", name: "novo", sessionFile: join(dir, "none.jsonl") }));
      assert.match(empty.panel.render(80).join("\n"), /novo/);
    } finally {
      empty.panel.dispose();
    }

    // Claude: fallback readScreen e atualização de screenOutput
    const claudeItem = makeItem({
      id: "c",
      name: "claude-agent",
      cli: "claude",
      statusState: createStatusState({ source: "claude", startTimeMs: Date.now() - 4_000 }),
      screenOutput: "saida claude 1\nsaida claude 2",
    });
    const claude = makeHarness([claudeItem]);
    try {
      let text = claude.panel.render(80).join("\n");
      assert.match(text, /saida claude 1/);
      assert.match(text, /rodando 00:0/);
      claude.state.items[0]!.screenOutput = "saida nova";
      text = claude.panel.render(80).join("\n");
      assert.match(text, /saida nova/);
      assert.doesNotMatch(text, /saida claude 1/);
    } finally {
      claude.panel.dispose();
    }

    // seleção inicial explícita e histórico limitado
    const history = makeHarness(
      [
        makeItem({ id: "keep", name: "keep", sessionFile: join(dir, "none.jsonl") }),
        makeItem({ id: "second", name: "second", sessionFile: join(dir, "none.jsonl") }),
      ],
      { initialId: "keep" },
    );
    try {
      history.panel.render(80);
      history.state.items = history.state.items.filter((item) => item.id === "keep");
      history.panel.render(80);
      for (let i = 0; i < MAX_PANEL_HISTORY + 1; i++) {
        const id = `extra-${i}`;
        history.state.items.push(makeItem({ id, name: `extra-${i}`, sessionFile: join(dir, "none.jsonl") }));
        history.panel.render(80);
        history.state.items = history.state.items.filter((item) => item.id !== id);
        history.panel.render(80);
      }
      const text = history.panel.render(80).join("\n");
      assert.match(text, new RegExp(`${MAX_PANEL_HISTORY + 1} total`));
      assert.match(text, /keep/);
    } finally {
      history.panel.dispose();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("timer do painel atualiza transcript ao vivo e para no dispose", async () => {
  const dir = tempDir();
  try {
    const file = sessionFile(dir, "live.jsonl", [
      { type: "message", message: { role: "user", content: "inicio" } },
    ]);
    const harness = makeHarness([makeItem({ id: "live", name: "live", sessionFile: file })]);
    try {
      harness.panel.render(80);
      const before = harness.renders();
      writeFileSync(
        file,
        JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "text", text: "ao vivo" }] } }) + "\n",
        { flag: "a" },
      );
      await new Promise((resolve) => setTimeout(resolve, 400));
      assert.ok(harness.renders() > before);
      assert.match(harness.panel.render(80).join("\n"), /ao vivo/);

      // notificação expira e o tick pede render
      harness.panel.handleInput("k");
      harness.panel.handleInput("k");
      harness.state.stopAllowed = false;
      harness.panel.handleInput("m");
      harness.panel.handleInput(ESCAPE);

      harness.panel.dispose();
      const afterDispose = harness.renders();
      await new Promise((resolve) => setTimeout(resolve, 400));
      assert.equal(harness.renders(), afterDispose);
      harness.panel.dispose();
    } finally {
      harness.panel.dispose();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("painel abre chat nativo com Enter/a e valida indisponibilidade", () => {
  const dir = tempDir();
  try {
    const { panel, state } = makeHarness([
      makeItem({ id: "n", name: "nativo", sessionFile: join(dir, "none.jsonl"), native: true }),
    ]);
    try {
      let text = panel.render(80).join("\n");
      assert.match(text, /Enter\/a chat nativo/);
      panel.handleInput(ENTER);
      assert.deepEqual(state.opened, ["n"]);
      text = panel.render(80).join("\n");
      assert.match(text, /Chat nativo aberto para nativo/);

      state.openChatResult = { error: "popup falhou" };
      panel.handleInput("a");
      assert.deepEqual(state.opened, ["n", "n"]);
      text = panel.render(80).join("\n");
      assert.match(text, /popup falhou/);

      state.openChatResult = undefined;
      state.items = [];
      panel.render(80);
      panel.handleInput(ENTER);
      text = panel.render(80).join("\n");
      assert.match(text, /já terminou/);
    } finally {
      panel.dispose();
    }

    const headless = makeHarness([
      makeItem({ id: "h", name: "headless", sessionFile: join(dir, "none2.jsonl") }),
    ]);
    try {
      let text = headless.panel.render(80).join("\n");
      assert.doesNotMatch(text, /Enter\/a chat nativo/);
      headless.panel.handleInput("a");
      text = headless.panel.render(80).join("\n");
      assert.match(text, /modo headless/);
      assert.deepEqual(headless.state.opened, []);
    } finally {
      headless.panel.dispose();
    }

    const noOpen = makeHarness([
      makeItem({ id: "x", name: "sem-open", sessionFile: join(dir, "none3.jsonl"), native: true }),
    ]);
    try {
      delete (noOpen.controller as any).openChat;
      noOpen.panel.render(80);
      noOpen.panel.handleInput("a");
      assert.match(noOpen.panel.render(80).join("\n"), /indisponível neste contexto/);
    } finally {
      noOpen.panel.dispose();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("painel tolera controller sem mudanças e status desconhecido", () => {
  const dir = tempDir();
  try {
    const item = makeItem({
      id: "x",
      name: "x",
      sessionFile: join(dir, "none.jsonl"),
      statusState: createStatusState({ source: "pi", startTimeMs: Date.now() }),
    });
    const harness = makeHarness([item]);
    try {
      harness.panel.render(80);
      const before = harness.renders();
      harness.panel.render(80);
      assert.equal(harness.renders(), before, "render não chama requestRender");
      // up/down nos limites e tecla desconhecida
      harness.panel.handleInput(UP);
      harness.panel.handleInput(DOWN);
      harness.panel.handleInput("z");
      assert.ok(harness.renders() >= before);
    } finally {
      harness.panel.dispose();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
