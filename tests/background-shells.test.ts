import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { visibleWidth } from "@earendil-works/pi-tui";
import { installBackgroundBash, runBackgroundCommand } from "../src/background-bash.ts";
import {
  BackgroundShellStore,
  MAX_BACKGROUND_SHELL_HISTORY,
  MAX_BACKGROUND_SHELL_OUTPUT,
  firstCommandLine,
  formatShellDuration,
  formatShellLabel,
  formatShellStatus,
  getBackgroundShellStore,
  sanitizeShellOutput,
} from "../src/background-shells.ts";
import {
  BackgroundShellsPanel,
  BackgroundShellsWidget,
  installBackgroundShellsUi,
} from "../src/background-shells-ui.ts";
import { createCustomUiHarness, createFakePi, fakeTheme, ESCAPE, DOWN, UP } from "./helpers/extension-harness.ts";

const PAGE_UP = "\x1b[5~";
const PAGE_DOWN = "\x1b[6~";
const HOME = "\x1b[H";
const END = "\x1b[F";

function withTimeout<T>(promise: Promise<T>, ms = 5000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), ms);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function waitUntil(check: () => boolean, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timeout waiting condition");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function makeTui(rows = 24) {
  let renders = 0;
  return {
    tui: {
      terminal: { rows },
      requestRender: () => {
        renders += 1;
      },
    },
    renders: () => renders,
  };
}

test("background shell store keeps parallel entries, streams output and notifies", () => {
  const store = new BackgroundShellStore();
  let notifications = 0;
  const unsubscribe = store.subscribe(() => {
    notifications += 1;
  });

  const first = store.start({ id: "s1", command: "make build", description: "build", cwd: "/tmp" });
  const second = store.start({ id: "s2", command: "npm test", cwd: "/tmp" });
  assert.equal(store.runningCount(), 2);
  assert.deepEqual(store.list().map((entry) => entry.id), ["s1", "s2"]);
  assert.equal(first.status, "running");
  assert.equal(notifications, 2);
  assert.throws(() => store.start({ id: "s1", command: "dup", cwd: "/tmp" }), /already exists/);

  store.appendOutput("s1", "compile\n");
  store.appendOutput("s1", "done\n");
  store.appendOutput("s2", "test output\n");
  assert.equal(store.get("s1")?.output, "compile\ndone\n");
  assert.equal(store.get("s1")?.outputVersion, 2);
  assert.equal(store.get("s2")?.output, "test output\n");
  assert.equal(notifications, 2, "output chunks do not notify structural listeners");
  store.appendOutput("missing", "x");
  store.appendOutput("s1", "");

  let stopCalls = 0;
  store.setStop("s1", () => {
    stopCalls += 1;
    return true;
  });
  assert.equal(store.stop("s1"), true);
  assert.equal(store.get("s1")?.stopRequested, true);
  assert.equal(stopCalls, 1);
  assert.equal(store.stop("s1"), false);
  assert.equal(store.stop("s2"), false, "no stopper registered");
  assert.equal(store.stop("missing"), false);

  store.finish("s1", { status: "stopped", exitCode: 143 });
  assert.equal(store.runningCount(), 1);
  assert.equal(store.get("s1")?.status, "stopped");
  assert.equal(store.get("s1")?.exitCode, 143);
  assert.equal(store.get("s1")?.stopRequested, false);
  store.finish("s1", { status: "completed", exitCode: 0 });
  assert.equal(store.get("s1")?.status, "stopped", "second finish is a no-op");
  store.finish("missing", { status: "failed", exitCode: 1 });

  store.finish("s2", { status: "failed", exitCode: 7 });
  assert.equal(store.runningCount(), 0);

  const capped = store.start({ id: "cap", command: "long", cwd: "/tmp" }, () => false);
  store.appendOutput("cap", "x".repeat(MAX_BACKGROUND_SHELL_OUTPUT + 10));
  assert.equal(store.get("cap")?.output.length, MAX_BACKGROUND_SHELL_OUTPUT);
  assert.equal(store.stop("cap"), false, "stopper returning false keeps entry untouched");
  assert.equal(capped.stopRequested, false);
  store.finish("cap", { status: "completed", exitCode: 0 });

  unsubscribe();
  const before = notifications;
  store.start({ id: "after", command: "echo", cwd: "/tmp" });
  assert.equal(notifications, before);
  store.finish("after", { status: "completed", exitCode: 0 });
});

test("background shell store prunes old finished entries and keeps running ones", () => {
  const store = new BackgroundShellStore();
  for (let i = 0; i < MAX_BACKGROUND_SHELL_HISTORY + 5; i++) {
    const id = `done-${i}`;
    store.start({ id, command: `echo ${i}`, cwd: "/tmp" });
    store.finish(id, { status: "completed", exitCode: 0 });
  }
  assert.equal(store.list().length, MAX_BACKGROUND_SHELL_HISTORY);
  assert.equal(store.get("done-0"), undefined);
  assert.equal(store.get("done-4"), undefined);
  assert.ok(store.get("done-5"));
  assert.ok(store.get("done-24"));

  store.start({ id: "still-running", command: "sleep 1", cwd: "/tmp" });
  for (let i = 0; i < MAX_BACKGROUND_SHELL_HISTORY; i++) {
    const id = `extra-${i}`;
    store.start({ id, command: "echo", cwd: "/tmp" });
    store.finish(id, { status: "completed", exitCode: 0 });
  }
  assert.equal(store.runningCount(), 1);
  assert.ok(store.get("still-running"));
  assert.equal(store.list().length, MAX_BACKGROUND_SHELL_HISTORY + 1);
});

test("background shell format helpers cover durations, labels, statuses and sanitization", () => {
  assert.equal(formatShellDuration(0), "0s");
  assert.equal(formatShellDuration(59_999), "59s");
  assert.equal(formatShellDuration(60_000), "1m 0s");
  assert.equal(formatShellDuration(125_000), "2m 5s");
  assert.equal(formatShellDuration(3_600_000 + 120_000), "1h 2m");

  assert.equal(firstCommandLine("  echo hi  \nsecond"), "echo hi");
  assert.equal(firstCommandLine("\n\n"), "");
  assert.equal(formatShellLabel({ command: "make test\nmore" }), "make test");
  assert.equal(formatShellLabel({ command: "make test", description: "build" }), "build — make test");
  assert.equal(formatShellLabel({ command: "   " }), "(comando)");

  assert.equal(formatShellStatus({ status: "running", stopRequested: false, exitCode: null }), "rodando");
  assert.equal(formatShellStatus({ status: "running", stopRequested: true, exitCode: null }), "parando…");
  assert.equal(formatShellStatus({ status: "completed", stopRequested: false, exitCode: 0 }), "concluído");
  assert.equal(formatShellStatus({ status: "failed", stopRequested: false, exitCode: 7 }), "falhou · exit 7");
  assert.equal(formatShellStatus({ status: "failed", stopRequested: false, exitCode: null }), "falhou");
  assert.equal(formatShellStatus({ status: "timed_out", stopRequested: false, exitCode: null }), "timeout");
  assert.equal(formatShellStatus({ status: "stopped", stopRequested: false, exitCode: null }), "parado");

  assert.deepEqual(sanitizeShellOutput(""), []);
  assert.deepEqual(
    sanitizeShellOutput("\x1b[31mred\x1b[0m\r\nline2\rprogress\x07"),
    ["red", "progress "],
  );
  assert.deepEqual(sanitizeShellOutput("a\r\nb\n"), ["a", "b"]);
  assert.deepEqual(sanitizeShellOutput("\x1b]8;;https://example.com\x1b\\link\x1b]8;;\x1b\\"), ["link"]);
});

test("getBackgroundShellStore reuses the global store", () => {
  const first = getBackgroundShellStore();
  const second = getBackgroundShellStore();
  assert.equal(first, second);
});

test("runBackgroundCommand streams output and stops the process group", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-code-bg-stop-"));
  try {
    let streamed = "";
    let markReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      markReady = resolve;
    });
    const handle = runBackgroundCommand("printf ready; sleep 3", {
      cwd: dir,
      timeoutMs: 10_000,
      onOutput: (chunk) => {
        streamed += chunk;
        if (streamed.includes("ready")) markReady();
      },
    });
    await withTimeout(ready);
    assert.equal(handle.stop(), true);
    assert.equal(handle.stop(), false);
    const result = await withTimeout(handle.done);
    assert.equal(result.status, "stopped");
    assert.match(result.output, /ready/);
    assert.equal(handle.stop(), false, "stop after finish is a no-op");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("installBackgroundBash updates the store and notifies stopped/completed shells", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-code-bg-store-"));
  try {
    const store = new BackgroundShellStore();
    const f = createFakePi();
    const returned = installBackgroundBash(f.pi, store);
    assert.equal(returned, store);
    const tool = f.tools.get("bash_background");

    const started = await tool.execute(
      "1",
      { command: "printf live; sleep 3", timeout: 30, description: "server" },
      undefined,
      undefined,
      { cwd: dir },
    );
    const id = started.structuredContent.id;
    assert.equal(store.get(id)?.status, "running");
    assert.equal(store.get(id)?.description, "server");
    await waitUntil(() => (store.get(id)?.output ?? "").includes("live"));
    assert.equal(store.stop(id), true);
    await waitUntil(() => store.get(id)?.status === "stopped");
    await waitUntil(() => f.messages.some((item) => item.msg.content.includes("<status>stopped</status>")));
    assert.equal(store.runningCount(), 0);

    const startedOk = await tool.execute(
      "2",
      { command: "printf ok", timeout: 5 },
      undefined,
      undefined,
      { cwd: dir },
    );
    const okId = startedOk.structuredContent.id;
    await waitUntil(() => store.get(okId)?.status === "completed");
    assert.equal(store.get(okId)?.exitCode, 0);
    assert.match(store.get(okId)?.output ?? "", /ok/);
    await waitUntil(() => f.messages.some((item) => item.msg.content.includes("<task-id>" + okId + "</task-id>")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("background notification renderer styles stopped shells", () => {
  let renderer: any;
  const pi: any = {
    registerTool: () => {},
    registerMessageRenderer: (_type: string, fn: any) => {
      renderer = fn;
    },
  };
  installBackgroundBash(pi);
  const message = {
    content:
      "<task-notification>\n<task-id>bg-1</task-id>\n<status>stopped</status>\n<exit-code>143</exit-code>\n<command>sleep 30</command>\n<output>\nbye\n</output>\n</task-notification>",
  };
  const comp = renderer(message, { expanded: true, outputPad: 1 }, fakeTheme);
  const text = comp.render(80).join("\n");
  assert.match(text, /stopped/);
  assert.match(text, /■/);
  assert.match(text, /bye/);
});

test("widget shows running count, opens on left click and hides when idle", () => {
  const store = new BackgroundShellStore();
  let opened = 0;
  const widget = new BackgroundShellsWidget(store, fakeTheme, () => {
    opened += 1;
  });
  assert.deepEqual(widget.render(80), []);

  store.start({ id: "a", command: "sleep 1", cwd: "/tmp" });
  let rendered = widget.render(80).join("\n");
  assert.match(rendered, /1 shell em segundo plano/);
  assert.match(rendered, /clique ou \/bg/);
  assert.equal(widget.handleMouse({ type: "press", button: "left" }), undefined);
  assert.equal(widget.handleMouse({ type: "click", button: "right" }), undefined);
  assert.deepEqual(widget.handleMouse({ type: "click", button: "left" }), { handled: true });
  assert.equal(opened, 1);

  store.start({ id: "b", command: "sleep 2", cwd: "/tmp" });
  rendered = widget.render(80).join("\n");
  assert.match(rendered, /2 shells em segundo plano/);
  widget.invalidate();

  store.finish("a", { status: "completed", exitCode: 0 });
  store.finish("b", { status: "completed", exitCode: 0 });
  assert.deepEqual(widget.render(80), []);
});

test("panel navigates parallel shells, scrolls logs, stops a shell and closes on Esc", () => {
  const store = new BackgroundShellStore();
  const now = Date.now();
  store.start({ id: "done-shell", command: "printf done", cwd: "/tmp", startedAt: now - 5000 });
  store.appendOutput("done-shell", "alpha\nbeta\n");
  store.finish("done-shell", { status: "completed", exitCode: 0 });
  store.start({ id: "failed-shell", command: "bad command", cwd: "/tmp", startedAt: now - 4000 });
  store.appendOutput("failed-shell", "boom\n");
  store.finish("failed-shell", { status: "failed", exitCode: 7 });

  let stopCalls = 0;
  store.start(
    { id: "run-shell", command: "serve", description: "server", cwd: "/tmp", startedAt: now - 1000 },
    () => {
      stopCalls += 1;
      return true;
    },
  );
  const manyLines = Array.from({ length: 40 }, (_, i) => `row-${String(i).padStart(2, "0")}`).join("\n");
  store.appendOutput("run-shell", manyLines);

  const { tui, renders } = makeTui(24);
  let doneCalls = 0;
  const panel = new BackgroundShellsPanel(tui, fakeTheme, store, () => {
    doneCalls += 1;
  });

  let screen = panel.render(80);
  let text = screen.join("\n");
  assert.match(text, /3 rodando|1 rodando/);
  assert.match(text, /run-shell/);
  assert.match(text, /row-39/);
  assert.doesNotMatch(text, /row-00/);
  assert.match(text, /seguindo/);
  assert.match(text, /k parar/);

  panel.handleInput(PAGE_UP);
  text = panel.render(80).join("\n");
  assert.match(text, /row-19/);
  assert.doesNotMatch(text, /row-39/);
  assert.match(text, /PgUp\/PgDn/);

  panel.handleInput(END);
  text = panel.render(80).join("\n");
  assert.match(text, /row-39/);

  panel.handleInput(HOME);
  text = panel.render(80).join("\n");
  assert.match(text, /row-00/);

  panel.handleInput(PAGE_DOWN);
  text = panel.render(80).join("\n");
  assert.match(text, /row-10/);

  for (let i = 0; i < 10; i++) panel.handleInput(PAGE_DOWN);
  text = panel.render(80).join("\n");
  assert.match(text, /row-39/);

  panel.handleInput("k");
  assert.equal(stopCalls, 1);
  assert.equal(store.get("run-shell")?.stopRequested, true);
  text = panel.render(80).join("\n");
  assert.match(text, /parando/);
  panel.handleInput("k");
  assert.equal(stopCalls, 1, "second k is ignored while stopping");
  store.finish("run-shell", { status: "stopped", exitCode: 143 });
  text = panel.render(80).join("\n");
  assert.match(text, /parado/);

  panel.handleInput(UP);
  text = panel.render(80).join("\n");
  assert.match(text, /failed-shell/);
  assert.match(text, /falhou · exit 7/);
  assert.match(text, /boom/);
  panel.handleInput("k");
  assert.equal(stopCalls, 1, "k on finished shell is a no-op");

  panel.handleInput(UP);
  text = panel.render(80).join("\n");
  assert.match(text, /done-shell/);
  assert.match(text, /concluído/);
  assert.match(text, /alpha/);
  panel.handleInput(UP);
  panel.handleInput(DOWN);
  panel.handleInput(DOWN);
  assert.ok(renders() > 0);
  panel.handleInput("unknown-key");

  const narrow = panel.render(20);
  for (const line of narrow) {
    assert.ok(visibleWidth(line) <= 20, `line overflows width: ${JSON.stringify(line)}`);
  }

  panel.handleInput(ESCAPE);
  assert.equal(doneCalls, 1);
  panel.dispose();
});

test("panel handles empty store and selection fallback after pruning", async () => {
  const emptyStore = new BackgroundShellStore();
  const { tui } = makeTui(24);
  let emptyDone = 0;
  const emptyPanel = new BackgroundShellsPanel(tui, fakeTheme, emptyStore, () => {
    emptyDone += 1;
  });
  assert.match(emptyPanel.render(80).join("\n"), /Nenhum shell em segundo plano/);
  emptyPanel.handleInput("k");
  emptyPanel.handleInput(UP);
  emptyPanel.handleInput(ESCAPE);
  assert.equal(emptyDone, 1);
  emptyPanel.dispose();

  const store = new BackgroundShellStore();
  store.start({ id: "old", command: "old", cwd: "/tmp" });
  store.finish("old", { status: "completed", exitCode: 0 });
  let renders = 0;
  const panel = new BackgroundShellsPanel(
    { terminal: { rows: 24 }, requestRender: () => { renders += 1; } },
    fakeTheme,
    store,
    () => {},
  );
  for (let i = 0; i < MAX_BACKGROUND_SHELL_HISTORY; i++) {
    const id = `new-${i}`;
    store.start({ id, command: `echo ${i}`, cwd: "/tmp" });
    store.finish(id, { status: "completed", exitCode: 0 });
  }
  assert.equal(store.get("old"), undefined);
  const text = panel.render(80).join("\n");
  assert.match(text, /new-19/);
  assert.ok(renders >= 0);

  store.appendOutput("new-19", ""); // no-op after finish
  await new Promise((resolve) => setTimeout(resolve, 300));
  panel.dispose();
});

test("panel refreshes when output changes while open", async () => {
  const store = new BackgroundShellStore();
  store.start({ id: "live", command: "stream", cwd: "/tmp" });
  const { tui, renders } = makeTui(24);
  const panel = new BackgroundShellsPanel(tui, fakeTheme, store, () => {});
  panel.render(80);
  const before = renders();
  store.appendOutput("live", "fresh output\n");
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.ok(renders() > before, "timer requests render after output change");
  assert.match(panel.render(80).join("\n"), /fresh output/);
  panel.dispose();
});

test("installBackgroundShellsUi wires widget, command and shortcut", async () => {
  const store = new BackgroundShellStore();
  const f = createFakePi();
  const h = createCustomUiHarness();
  installBackgroundShellsUi(f.pi, store);
  assert.ok(f.commands.has("bg"));
  assert.ok(f.shortcuts.has("ctrl+alt+b"));

  await f.handlers.session_start[0]({}, h.ctx);
  assert.equal(h.widgets.at(-1)?.[0], "pi-code.background-shells");
  assert.equal(h.widgets.at(-1)?.[1], undefined);

  store.start({ id: "web", command: "npm run dev", description: "dev server", cwd: "/tmp" });
  const widgetEntry = h.widgets.at(-1)!;
  assert.equal(widgetEntry[0], "pi-code.background-shells");
  assert.equal(widgetEntry[2]?.placement, "aboveEditor");
  const widget = widgetEntry[1]({ requestRender: () => {} }, fakeTheme);
  assert.match(widget.render(80).join("\n"), /1 shell em segundo plano/);
  assert.deepEqual(widget.handleMouse({ type: "click", button: "left" }), { handled: true });
  let call = await h.waitForCustom(0);
  assert.equal(call.options?.overlay, true);
  assert.match(call.component.render(80).join("\n"), /web/);
  call.component.handleInput(ESCAPE);
  call.component.dispose?.();
  await new Promise((resolve) => setTimeout(resolve, 0));

  const bgPromise = f.commands.get("bg").handler("", h.ctx);
  call = await h.waitForCustom(1);
  call.component.handleInput(ESCAPE);
  call.component.dispose?.();
  await bgPromise;
  await new Promise((resolve) => setTimeout(resolve, 0));

  const shortcutPromise = f.shortcuts.get("ctrl+alt+b").handler(h.ctx);
  call = await h.waitForCustom(2);
  call.component.render(80);
  call.component.handleInput(ESCAPE);
  call.component.dispose?.();
  await shortcutPromise;

  await f.handlers.session_shutdown[0]();
  assert.equal(h.widgets.at(-1)?.[1], undefined);
});

test("installBackgroundShellsUi handles no shells, headless mode and overlay errors", async () => {
  const store = new BackgroundShellStore();
  const f = createFakePi();
  const h = createCustomUiHarness();
  installBackgroundShellsUi(f.pi, store);
  await f.commands.get("bg").handler("", h.ctx);
  assert.equal(h.customCalls.length, 0);
  assert.match(h.notices.at(-1)?.[0] ?? "", /Nenhum shell em segundo plano/);

  store.start({ id: "one", command: "sleep 1", cwd: "/tmp" });
  const headless = createCustomUiHarness({ hasUI: false });
  await f.commands.get("bg").handler("", headless.ctx);
  assert.equal(headless.customCalls.length, 0);

  const notices: Array<[string, string | undefined]> = [];
  const failingCtx: any = {
    hasUI: true,
    ui: {
      custom: async () => {
        throw new Error("overlay boom");
      },
      notify: (message: string, level?: string) => notices.push([message, level]),
    },
  };
  await f.commands.get("bg").handler("", failingCtx);
  assert.match(notices.at(-1)?.[0] ?? "", /Falha ao abrir logs/);
});

test("installBackgroundShellsUi tolerates a bare pi object", () => {
  const pi: any = {};
  const store = new BackgroundShellStore();
  assert.doesNotThrow(() => installBackgroundShellsUi(pi, store));
  store.start({ id: "x", command: "true", cwd: "/tmp" });
});

test("panel down key stops at ends and clear/end follow states", () => {
  const store = new BackgroundShellStore();
  store.start({ id: "one", command: "one", cwd: "/tmp" });
  store.appendOutput("one", "line1\nline2\nline3\n");
  const { tui } = makeTui(12);
  const panel = new BackgroundShellsPanel(tui, fakeTheme, store, () => {});
  let text = panel.render(60).join("\n");
  assert.match(text, /line3/);
  panel.handleInput(DOWN);
  panel.handleInput(HOME);
  text = panel.render(60).join("\n");
  assert.match(text, /line1/);
  panel.handleInput(PAGE_DOWN);
  panel.handleInput(END);
  text = panel.render(60).join("\n");
  assert.match(text, /line3/);
  panel.dispose();
});
