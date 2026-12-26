import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import subagentDone, {
  findLatestAssistantError,
  isAbortedAgentEnd,
  parseDeniedTools,
  runningChildrenCount,
  shouldAutoExitOnAgentEnd,
  shouldMarkUserTookOver,
} from "./subagent-done.ts";

const ENV_KEYS = [
  "PI_SUBAGENT_NAME",
  "PI_SUBAGENT_AGENT",
  "PI_DENY_TOOLS",
  "PI_SUBAGENT_AUTO_EXIT",
  "PI_SUBAGENT_NATIVE",
  "PI_SUBAGENT_ID",
  "PI_SUBAGENT_ACTIVITY_FILE",
  "PI_SUBAGENT_SESSION",
] as const;

function snapshotEnv(): Record<string, string | undefined> {
  const saved: Record<string, string | undefined> = {};
  for (const key of ENV_KEYS) saved[key] = process.env[key];
  return saved;
}

function restoreEnv(saved: Record<string, string | undefined>): void {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
}

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "subagents-done-"));
}

function fakeTheme() {
  const wrap = (_color: string, text: string) => text;
  return {
    bg: wrap,
    bold: (text: string) => text,
    fg: wrap,
    dim: (text: string) => text,
    muted: (text: string) => text,
    error: (text: string) => text,
    accent: (text: string) => text,
  };
}

function createFakePi() {
  const handlers = new Map<string, Array<(...args: any[]) => any>>();
  const shortcuts: Array<{ key: string; opts: any }> = [];
  const tools: any[] = [];
  return {
    handlers,
    shortcuts,
    tools,
    on(event: string, handler: (...args: any[]) => any) {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
    },
    getAllTools() {
      return [{ name: "zeta" }, { name: "alpha" }, { name: "mid" }];
    },
    registerShortcut(key: string, opts: any) {
      shortcuts.push({ key, opts });
    },
    registerTool(tool: any) {
      tools.push(tool);
    },
    emit(event: string, ...args: any[]) {
      for (const handler of handlers.get(event) ?? []) handler(...args);
    },
  };
}

function createFakeCtx() {
  const widgets: Array<{ id: string; factory: any; opts: any }> = [];
  let shutdowns = 0;
  return {
    widgets,
    get shutdowns() {
      return shutdowns;
    },
    ui: {
      setWidget(id: string, factory: any, opts: any) {
        widgets.push({ id, factory, opts });
      },
    },
    shutdown() {
      shutdowns += 1;
    },
  };
}

test("funções puras: takeover, children, auto-exit, erro e denied tools", () => {
  assert.equal(shouldMarkUserTookOver(false), false);
  assert.equal(shouldMarkUserTookOver(true), true);

  const symbol = Symbol.for("pi-subagents/running-children-count");
  const g = globalThis as any;
  const prev = g[symbol];
  try {
    delete g[symbol];
    assert.equal(runningChildrenCount(), 0);
    g[symbol] = () => 3;
    assert.equal(runningChildrenCount(), 3);
    g[symbol] = () => 0;
    assert.equal(runningChildrenCount(), 0);
    g[symbol] = () => -2;
    assert.equal(runningChildrenCount(), 0);
    g[symbol] = () => "3";
    assert.equal(runningChildrenCount(), 0);
    g[symbol] = () => {
      throw new Error("boom");
    };
    assert.equal(runningChildrenCount(), 0);
    g[symbol] = 42;
    assert.equal(runningChildrenCount(), 0);
  } finally {
    if (prev === undefined) delete g[symbol];
    else g[symbol] = prev;
  }

  assert.equal(shouldAutoExitOnAgentEnd(false, undefined), true);
  assert.equal(shouldAutoExitOnAgentEnd(false, []), true);
  assert.equal(
    shouldAutoExitOnAgentEnd(true, [{ role: "user" }, { role: "assistant", stopReason: "stop" }]),
    true,
  );
  assert.equal(
    shouldAutoExitOnAgentEnd(true, [{ role: "assistant", stopReason: "aborted" }]),
    false,
  );
  assert.equal(
    shouldAutoExitOnAgentEnd(true, [{ role: "assistant", stopReason: "aborted" }], { exitOnAbort: true }),
    true,
  );
  assert.equal(isAbortedAgentEnd(undefined), false);
  assert.equal(isAbortedAgentEnd([]), false);
  assert.equal(isAbortedAgentEnd([{ role: "assistant", stopReason: "aborted" }]), true);
  assert.equal(isAbortedAgentEnd([{ role: "assistant", stopReason: "aborted" }, { role: "user" }]), true);
  assert.equal(isAbortedAgentEnd([{ role: "assistant", stopReason: "stop" }]), false);
  assert.equal(
    shouldAutoExitOnAgentEnd(true, [
      { role: "assistant", stopReason: "stop" },
      { role: "user" },
    ]),
    true,
  );
  assert.equal(
    shouldAutoExitOnAgentEnd(true, [{ role: "assistant", stopReason: "error" }]),
    true,
  );

  assert.equal(findLatestAssistantError(undefined), null);
  assert.equal(findLatestAssistantError([]), null);
  assert.equal(findLatestAssistantError([{ role: "user" }]), null);
  assert.equal(
    findLatestAssistantError([{ role: "assistant", stopReason: "stop" }]),
    null,
  );
  assert.deepEqual(
    findLatestAssistantError([
      { role: "assistant", stopReason: "error", errorMessage: " falha  " },
      { role: "user" },
    ]),
    { errorMessage: "falha", stopReason: "error" },
  );
  assert.deepEqual(
    findLatestAssistantError([{ role: "assistant", stopReason: "error" }]),
    {
      errorMessage: "Subagent agent loop ended with stopReason=error (no errorMessage field).",
      stopReason: "error",
    },
  );

  assert.deepEqual(parseDeniedTools(undefined), []);
  assert.deepEqual(parseDeniedTools(""), []);
  assert.deepEqual(parseDeniedTools(" bash, rm ,, edit "), ["bash", "rm", "edit"]);
});

test("plugin registra handlers, widget, shortcut, tool e cobre ciclo de vida", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const saved = snapshotEnv();
  const dir = tempDir();
  const activityFile = join(dir, "activity.json");
  const sessionFile = join(dir, "session.jsonl");
  const symbol = Symbol.for("pi-subagents/running-children-count");
  const g = globalThis as any;
  const prevSymbol = g[symbol];

  try {
    process.env.PI_SUBAGENT_NAME = "worker";
    process.env.PI_SUBAGENT_AGENT = "workerAgent";
    process.env.PI_DENY_TOOLS = "bash, rm";
    process.env.PI_SUBAGENT_AUTO_EXIT = "1";
    process.env.PI_SUBAGENT_ID = "child-1";
    process.env.PI_SUBAGENT_ACTIVITY_FILE = activityFile;
    process.env.PI_SUBAGENT_SESSION = sessionFile;

    const pi = createFakePi();
    subagentDone(pi as any);
    const ctx = createFakeCtx();

    for (const event of [
      "session_start",
      "input",
      "before_agent_start",
      "agent_start",
      "agent_end",
      "turn_start",
      "turn_end",
      "before_provider_request",
      "after_provider_response",
      "message_update",
      "tool_execution_start",
      "tool_call",
      "tool_execution_update",
      "tool_result",
      "tool_execution_end",
      "session_shutdown",
    ]) {
      assert.ok(pi.handlers.has(event), `handler ausente: ${event}`);
    }
    assert.equal(pi.shortcuts.length, 1);
    assert.equal(pi.shortcuts[0].key, "ctrl+alt+o");
    assert.equal(pi.tools.length, 1);
    const askTool = pi.tools[0];
    assert.equal(askTool.name, "ask_question");

    // session_start: popula ferramentas e configura widget collapsed.
    pi.emit("session_start", {}, ctx);
    assert.equal(ctx.widgets.length, 1);
    assert.equal(ctx.widgets[0].id, "subagent-tools");
    assert.equal(ctx.widgets[0].opts.placement, "aboveEditor");
    const collapsedBox = ctx.widgets[0].factory({}, fakeTheme());
    assert.ok(collapsedBox);

    // Atalho alterna expandido/collapsed.
    pi.shortcuts[0].opts.handler(ctx);
    assert.equal(ctx.widgets.length, 2);
    const expandedBox = ctx.widgets[1].factory({}, fakeTheme());
    assert.ok(expandedBox);
    pi.shortcuts[0].opts.handler(ctx);
    assert.equal(ctx.widgets.length, 3);
    assert.ok(ctx.widgets[2].factory({}, fakeTheme()));

    // renderCall do tool
    const rendered = askTool.renderCall({ question: "Qual caminho?" }, fakeTheme());
    assert.ok(rendered);

    // Eventos básicos
    pi.emit("input", {});
    pi.emit("before_agent_start", {});
    pi.emit("agent_start", {});
    pi.emit("input", {});
    pi.emit("turn_start", { turnIndex: 1 });
    pi.emit("turn_end", { turnIndex: 1 });
    pi.emit("before_provider_request", {});
    pi.emit("after_provider_response", {});
    pi.emit("message_update", { assistantMessageEvent: { type: "delta" } });
    pi.emit("tool_execution_start", { toolCallId: "c1", toolName: "read" });
    pi.emit("tool_call", { toolCallId: "c1", toolName: "read" });
    pi.emit("tool_execution_update", { toolCallId: "c1", toolName: "read" });
    pi.emit("tool_result", { toolCallId: "c1", toolName: "read" });
    pi.emit("tool_execution_end", { toolCallId: "c1", toolName: "read" });
    t.mock.timers.tick(600);
    const eventsActivity = JSON.parse(readFileSync(activityFile, "utf8"));
    assert.equal(eventsActivity.sequence > 0, true);

    // Crianças em execução impedem o auto-exit.
    g[symbol] = () => 1;
    pi.emit("agent_end", { messages: [{ role: "assistant", stopReason: "stop" }] }, ctx);
    assert.equal(ctx.shutdowns, 0);
    delete g[symbol];

    // ask_question sem sessão falha.
    const savedSession = process.env.PI_SUBAGENT_SESSION;
    delete process.env.PI_SUBAGENT_SESSION;
    await assert.rejects(
      () => askTool.execute("id", { question: "Q?" }, undefined, undefined, undefined),
      /PI_SUBAGENT_SESSION/,
    );
    process.env.PI_SUBAGENT_SESSION = savedSession;

    // ask_question grava .ask e mantém sessão aberta no agent_end.
    const askResult = await askTool.execute("id", { question: "Q?" }, undefined, undefined, undefined);
    assert.match(askResult.content[0].text, /Question sent to the orchestrator/);
    assert.deepEqual(askResult.details, { question: "Q?" });
    assert.deepEqual(JSON.parse(readFileSync(`${sessionFile}.ask`, "utf8")), {
      name: "worker",
      agent: "workerAgent",
      question: "Q?",
    });
    pi.emit("agent_end", { messages: [{ role: "assistant", stopReason: "stop" }] }, ctx);
    assert.equal(ctx.shutdowns, 0);

    // agent_start limpa awaitingAnswer; agente abortado não dá auto-exit.
    pi.emit("agent_start", {});
    pi.emit("agent_end", { messages: [{ role: "assistant", stopReason: "aborted" }] }, ctx);
    assert.equal(ctx.shutdowns, 0);

    // Erro no último assistant: grava sidecar .exit e encerra.
    pi.emit(
      "agent_end",
      {
        messages: [
          { role: "assistant", stopReason: "error", errorMessage: "falhou de verdade" },
        ],
      },
      ctx,
    );
    assert.equal(ctx.shutdowns, 1);
    assert.deepEqual(JSON.parse(readFileSync(`${sessionFile}.exit`, "utf8")), {
      type: "error",
      errorMessage: "falhou de verdade",
      stopReason: "error",
    });

    // Falha ao gravar sidecar é best-effort e não impede shutdown.
    process.env.PI_SUBAGENT_SESSION = join(dir, "nao-existe", "s.jsonl");
    pi.emit(
      "agent_end",
      { messages: [{ role: "assistant", stopReason: "error", errorMessage: "x" }] },
      ctx,
    );
    assert.equal(ctx.shutdowns, 2);

    pi.emit("session_shutdown", { reason: "reload" });
    t.mock.timers.tick(600);
  } finally {
    if (prevSymbol === undefined) delete g[symbol];
    else g[symbol] = prevSymbol;
    restoreEnv(saved);
    t.mock.timers.reset();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("filho nativo com auto-exit encerra no abort e grava sidecar aborted", () => {
  const saved = snapshotEnv();
  const dir = tempDir();
  const sessionFile = join(dir, "native-abort.jsonl");
  try {
    for (const key of ENV_KEYS) delete process.env[key];
    process.env.PI_SUBAGENT_AUTO_EXIT = "1";
    process.env.PI_SUBAGENT_NATIVE = "1";
    process.env.PI_SUBAGENT_ID = "child-native";
    process.env.PI_SUBAGENT_ACTIVITY_FILE = join(dir, "activity.json");
    process.env.PI_SUBAGENT_SESSION = sessionFile;

    const pi = createFakePi();
    subagentDone(pi as any);
    const ctx = createFakeCtx();
    pi.emit("session_start", {}, ctx);
    pi.emit("agent_start", {});
    pi.emit("agent_end", { messages: [{ role: "assistant", stopReason: "aborted" }] }, ctx);
    assert.equal(ctx.shutdowns, 1);
    assert.deepEqual(JSON.parse(readFileSync(`${sessionFile}.exit`, "utf8")), { type: "aborted" });

    pi.emit("session_shutdown", { reason: "quit" });
  } finally {
    restoreEnv(saved);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("plugin sem auto-exit parqueia no agent_end; sessão sem env usa defaults e quit", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const saved = snapshotEnv();
  const dir = tempDir();
  const activityFile = join(dir, "activity.json");
  try {
    for (const key of ENV_KEYS) delete process.env[key];
    process.env.PI_SUBAGENT_AUTO_EXIT = "0";
    process.env.PI_SUBAGENT_ID = "child-2";
    process.env.PI_SUBAGENT_ACTIVITY_FILE = activityFile;
    process.env.PI_SUBAGENT_SESSION = join(dir, "session.jsonl");

    const pi = createFakePi();
    subagentDone(pi as any);
    const ctx = createFakeCtx();
    pi.emit("session_start", {}, ctx);
    // Sem deny tools e sem labels: widget collapsed e expandido funcionam.
    assert.ok(ctx.widgets[0].factory({}, fakeTheme()));
    pi.shortcuts[0].opts.handler(ctx);
    assert.ok(ctx.widgets[1].factory({}, fakeTheme()));

    pi.emit("agent_end", { messages: [{ role: "assistant", stopReason: "stop" }] }, ctx);
    assert.equal(ctx.shutdowns, 0);
    const activity = JSON.parse(readFileSync(activityFile, "utf8"));
    assert.equal(activity.phase, "waiting");

    pi.emit("session_shutdown", { reason: "quit" });
    t.mock.timers.tick(100);
    const finalActivity = JSON.parse(readFileSync(activityFile, "utf8"));
    assert.equal(finalActivity.phase, "done");
    assert.equal(finalActivity.latestEvent, "session_shutdown");
    assert.equal(existsSync(`${join(dir, "session.jsonl")}.exit`), false);
  } finally {
    restoreEnv(saved);
    t.mock.timers.reset();
    rmSync(dir, { recursive: true, force: true });
  }
});
