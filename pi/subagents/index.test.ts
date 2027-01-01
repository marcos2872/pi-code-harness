import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, afterEach, test } from "node:test";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { createStatusState } from "./status.ts";
import { getSubagentActivityFile } from "./activity.ts";
import { nameRegistryPath, registerName, writeSubagentLoadout } from "./session.ts";
import { isTmuxAvailable, killTmuxServer, tmuxPaneInfo } from "./tmux.ts";

// Isola HOME / config dir antes de importar index.ts (CLAUDE_SESSIONS_DIR e
// statusConfig são calculados no load do módulo).
const ROOT = mkdtempSync(join(tmpdir(), "subagents-index-"));
const HOME = join(ROOT, "home");
const AGENT_DIR = join(HOME, ".pi", "agent");
const BIN = join(ROOT, "bin");
const EMPTY_BIN = join(ROOT, "empty-bin");
mkdirSync(AGENT_DIR, { recursive: true });
mkdirSync(BIN, { recursive: true });
mkdirSync(EMPTY_BIN, { recursive: true });

writeFileSync(
  join(BIN, "pi"),
  `#!/bin/bash
S="\${PI_SUBAGENT_SESSION:-}"
case "\$FAKE_PI_MODE" in
  launch-success)
    printf '%s\\n' '{"type":"session","version":3,"id":"child-sess-1","timestamp":"2026-01-01T00:00:00.000Z","cwd":"/tmp"}' > "\$S"
    printf '%s\\n' '{"type":"message","id":"m1","message":{"role":"assistant","content":[{"type":"text","text":"All done from fake pi"}],"model":"anthropic/claude-3","usage":{"input":1200,"output":340,"cacheRead":50,"cacheWrite":20,"totalTokens":2000,"cost":{"total":0.012}}}}' >> "\$S"
    printf '{"type":"done"}' > "\$S.exit"
    ;;
  resume)
    printf '%s\\n' '{"type":"message","id":"m2","message":{"role":"assistant","content":[{"type":"text","text":"Resumed from fake pi"}]}}' >> "\$S"
    printf '{"type":"done"}' > "\$S.exit"
    ;;
  resume-nooutput)
    printf '{"type":"done"}' > "\$S.exit"
    ;;
  error)
    printf '%s\\n' '{"type":"error","errorMessage":"provider down"}' > "\$S.exit"
    ;;
  slow)
    printf '%s\\n' '{"type":"session","version":3,"id":"child-slow","timestamp":"2026-01-01T00:00:00.000Z","cwd":"/tmp"}' > "\$S"
    printf '%s\\n' '{"type":"message","id":"u1","message":{"role":"user","content":"tarefa lenta"}}' >> "\$S"
    printf '%s\\n' '{"type":"message","id":"a1","message":{"role":"assistant","content":[{"type":"text","text":"parcial do fake pi"}]}}' >> "\$S"
    sleep 5
    ;;
  native-ok)
    printf '%s\\n' '{"type":"session","version":3,"id":"child-native","timestamp":"2026-01-01T00:00:00.000Z","cwd":"/tmp"}' > "\$S"
    printf '%s\\n' '{"type":"message","id":"u1","message":{"role":"user","content":"tarefa nativa"}}' >> "\$S"
    printf '%s\\n' '{"type":"message","id":"a1","message":{"role":"assistant","content":[{"type":"text","text":"Nativo ok do fake pi"}]}}' >> "\$S"
    ;;
  native-abort)
    printf '%s\\n' '{"type":"session","version":3,"id":"child-abort","timestamp":"2026-01-01T00:00:00.000Z","cwd":"/tmp"}' > "\$S"
    printf '%s\\n' '{"type":"message","id":"u1","message":{"role":"user","content":"tarefa abortada"}}' >> "\$S"
    printf '%s\\n' '{"type":"message","id":"a1","message":{"role":"assistant","content":[{"type":"text","text":"parcial abortado"}]}}' >> "\$S"
    printf '{"type":"aborted"}' > "\$S.exit"
    ;;
esac
echo "__SUBAGENT_DONE_0__"
exit 0
`,
  { mode: 0o755 },
);

writeFileSync(
  join(BIN, "claude"),
  `#!/bin/bash
if [ -n "\$FAKE_CLAUDE_NOOUTPUT" ]; then
  exit "\${FAKE_CLAUDE_EXIT:-0}"
fi
if [ -n "\$PI_CLAUDE_SENTINEL" ]; then
  printf 'claude summary from sentinel' > "\$PI_CLAUDE_SENTINEL"
  if [ -n "\$FAKE_CLAUDE_TRANSCRIPT_SRC" ]; then
    printf '%s\\n' "\$FAKE_CLAUDE_TRANSCRIPT_SRC" > "\$PI_CLAUDE_SENTINEL.transcript"
  fi
fi
echo "__SUBAGENT_DONE_0__"
exit 0
`,
  { mode: 0o755 },
);

const ORIG_CWD = process.cwd();
const ORIG_PATH = process.env.PATH ?? "";
const ORIG_AGENT_DIR = process.env.PI_CODING_AGENT_DIR;
const ORIG_SUBAGENT_AGENT = process.env.PI_SUBAGENT_AGENT;
const ORIG_SUBAGENT_ALLOWED = process.env.PI_SUBAGENT_ALLOWED;
const EXTRA_ENV_KEYS = [
  "PI_SUBAGENTS_NATIVE",
  "PI_SUBAGENTS_TMUX_BIN",
  "PI_SUBAGENTS_TMUX_SOCKET",
  "PI_SUBAGENTS_TERMINAL",
  "PI_SUBAGENTS_AMBIENT_TMUX_BIN",
  "TMUX",
] as const;
const ORIG_EXTRA_ENV: Record<string, string | undefined> = {};
for (const key of EXTRA_ENV_KEYS) ORIG_EXTRA_ENV[key] = process.env[key];

delete process.env.PI_SUBAGENT_ALLOWED;
delete process.env.PI_SUBAGENT_AGENT;
process.env.HOME = HOME;
process.env.PI_CODING_AGENT_DIR = AGENT_DIR;
process.env.PI_SUBAGENT_SHELL_READY_DELAY_MS = "0";
process.env.PATH = `${BIN}:${ORIG_PATH}`;

const mod: any = await import("./index.ts");
const subagentsExtension = mod.default as (pi: any) => void;
const T = mod.__test__ as any;

const handlers = new Map<string, Array<(...args: any[]) => any>>();
const tools = new Map<string, any>();
const commands = new Map<string, any>();
const shortcuts = new Map<string, any>();
const renderers = new Map<string, (...args: any[]) => any>();
const sentMessages: Array<{ message: any; options: any }> = [];
const userMessages: string[] = [];

const fakePi = {
  on(event: string, handler: (...args: any[]) => any) {
    const list = handlers.get(event) ?? [];
    list.push(handler);
    handlers.set(event, list);
  },
  registerTool(tool: any) {
    tools.set(tool.name, tool);
  },
  registerCommand(name: string, command: any) {
    commands.set(name, command);
  },
  registerShortcut(shortcut: string, options: any) {
    shortcuts.set(shortcut, options);
  },
  registerMessageRenderer(type: string, fn: (...args: any[]) => any) {
    renderers.set(type, fn);
  },
  sendMessage(message: any, options: any) {
    sentMessages.push({ message, options });
  },
  sendUserMessage(text: string) {
    userMessages.push(text);
  },
};

initTheme("dark", false);
subagentsExtension(fakePi);
const sessionShutdown = handlers.get("session_shutdown")?.[0];
const sessionStart = handlers.get("session_start")?.[0];

function resetAbortController() {
  (globalThis as any)[Symbol.for("pi-subagents/poll-abort-controller")] = new AbortController();
}

function setFakePath() {
  process.env.PATH = `${BIN}:${ORIG_PATH}`;
}

function setMuxlessPath() {
  process.env.PATH = EMPTY_BIN;
}

function restoreEnv() {
  process.env.PATH = ORIG_PATH;
  if (ORIG_AGENT_DIR === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = ORIG_AGENT_DIR;
  if (ORIG_SUBAGENT_AGENT === undefined) delete process.env.PI_SUBAGENT_AGENT;
  else process.env.PI_SUBAGENT_AGENT = ORIG_SUBAGENT_AGENT;
  if (ORIG_SUBAGENT_ALLOWED === undefined) delete process.env.PI_SUBAGENT_ALLOWED;
  else process.env.PI_SUBAGENT_ALLOWED = ORIG_SUBAGENT_ALLOWED;
  process.env.PI_SUBAGENT_SHELL_READY_DELAY_MS = "0";
  process.env.PI_CODING_AGENT_DIR = AGENT_DIR;
  for (const key of [
    "FAKE_PI_MODE",
    "FAKE_CLAUDE_NOOUTPUT",
    "FAKE_CLAUDE_EXIT",
    "FAKE_CLAUDE_TRANSCRIPT_SRC",
  ]) {
    delete process.env[key];
  }
  for (const key of EXTRA_ENV_KEYS) {
    if (ORIG_EXTRA_ENV[key] === undefined) delete process.env[key];
    else process.env[key] = ORIG_EXTRA_ENV[key];
  }
  process.chdir(ORIG_CWD);
}

afterEach(() => {
  if (sessionShutdown) sessionShutdown({}, { hasUI: false, ui: {} });
  running().clear();
  T.reservedNames.clear();
  sentMessages.length = 0;
  userMessages.length = 0;
  restoreEnv();
  process.env.PATH = `${BIN}:${ORIG_PATH}`;
  if (sessionStart) sessionStart({}, { hasUI: false, ui: {} });
});

after(() => {
  if (sessionShutdown) sessionShutdown({}, { hasUI: false, ui: {} });
  restoreEnv();
  rmSync(ROOT, { recursive: true, force: true });
});

function running(): Map<string, any> {
  return T.runningSubagents;
}

function tempDir(prefix: string): string {
  return mkdtempSync(join(ROOT, `${prefix}-`));
}

function waitForMessage(
  predicate: (entry: { message: any; options: any }) => boolean,
  timeoutMs = 4500,
): Promise<{ message: any; options: any }> {
  const existing = sentMessages.find(predicate);
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      const found = sentMessages.find(predicate);
      if (found) {
        clearInterval(timer);
        resolve(found);
      } else if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        reject(new Error("timeout waiting for message"));
      }
    }, 20);
  });
}

const theme = {
  fg(_color: string, text: string) {
    return String(text);
  },
  bg(_color: string, text: string) {
    return String(text);
  },
  bold(text: string) {
    return String(text);
  },
};

function makeCtx(opts: {
  sessionFile?: string | null;
  sessionId?: string;
  sessionDir?: string;
  cwd?: string;
  hasUI?: boolean;
  selects?: Array<string | undefined>;
  customResult?: string | undefined;
  models?: any[];
  notifications?: Array<[string, string]>;
} = {}) {
  const notifications = opts.notifications ?? [];
  const selects = [...(opts.selects ?? [])];
  const sessionDir = opts.sessionDir ?? tempDir("session-dir");
  const sessionId = opts.sessionId ?? "parent-session";
  const sessionFile = opts.sessionFile === undefined ? null : opts.sessionFile;
  const ctx: any = {
    cwd: opts.cwd ?? tempDir("cwd"),
    sessionManager: {
      getSessionFile: () => sessionFile,
      getSessionId: () => sessionId,
      getSessionDir: () => sessionDir,
    },
    hasUI: opts.hasUI ?? false,
    ui: {
      notify(message: string, level: string) {
        notifications.push([message, level]);
      },
      async select(_title: string, _options: string[]) {
        return selects.shift();
      },
      async custom(factory: any) {
        return await new Promise((resolve) => {
          factory({ requestRender() {} }, theme, {}, resolve);
          resolve(opts.customResult);
        });
      },
    },
    scopedModels: opts.models?.map((model) => ({ model })),
    modelRegistry: opts.models
      ? { getAvailable: () => opts.models }
      : undefined,
  };
  return { ctx, notifications };
}

async function execTool(name: string, params: any, ctx: any) {
  const tool = tools.get(name);
  assert.ok(tool, `tool ${name} registered`);
  return tool.execute("call-1", params, undefined, () => {}, ctx);
}

function validActivity(id: string, overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    runningChildId: id,
    createdAt: 1000,
    updatedAt: 2000,
    sequence: 3,
    latestEvent: "tool_execution_start",
    phase: "active",
    agentActive: true,
    turnActive: true,
    providerActive: false,
    toolActive: true,
    activeScope: "tool",
    activeSince: 1500,
    waitingSince: 1400,
    turnIndex: 1,
    toolName: "bash",
    ...overrides,
  };
}

function makeSnapshot(overrides: Record<string, unknown> = {}) {
  return {
    kind: "starting",
    elapsedMs: 0,
    elapsedText: "0s",
    activeSinceMs: null,
    activeDurationText: null,
    activeScope: null,
    waitingSinceMs: null,
    waitingDurationText: null,
    latestEvent: null,
    activityLabel: null,
    snapshotState: "unseen",
    snapshotError: null,
    snapshotProblemText: null,
    statusLabel: null,
    ...overrides,
  };
}

function makeRunning(overrides: Record<string, unknown> = {}) {
  const startTime = (overrides.startTime as number) ?? Date.now() - 5000;
  return {
    id: "run-1",
    name: "worker",
    task: "do work",
    surface: "test-surface",
    startTime,
    sessionFile: join(ROOT, "child-session.jsonl"),
    statusState: createStatusState({ source: "pi", startTimeMs: startTime }),
    interactive: false,
    ...overrides,
  };
}

// ── Helpers puros ──────────────────────────────────────────────────────────

test("formatadores de tempo, tokens, contexto e uso", () => {
  assert.equal(T.formatElapsed(0), "0s");
  assert.equal(T.formatElapsed(59), "59s");
  assert.equal(T.formatElapsed(60), "1m 0s");
  assert.equal(T.formatElapsed(125), "2m 5s");

  assert.equal(T.formatTokens(850), "850");
  assert.equal(T.formatTokens(1234), "1.2k");
  assert.equal(T.formatTokens(9999), "10.0k");
  assert.equal(T.formatTokens(15300), "15k");
  assert.equal(T.formatTokens(999999), "1000k");

  assert.equal(T.contextWindowFor(null), undefined);
  assert.equal(T.contextWindowFor("anthropic/claude-3"), 200000);
  assert.equal(T.contextWindowFor("openai/gpt-4.1"), 128000);
  assert.equal(T.contextWindowFor("openai/gpt-4o"), 128000);
  assert.equal(T.contextWindowFor("google/gemini-pro"), 1000000);
  assert.equal(T.contextWindowFor("desconhecido/model"), undefined);

  assert.equal(T.formatContextUsage(37000, undefined), "37k ctx");
  assert.equal(T.formatContextUsage(36000, 200000), "18.0%/200k");
  assert.equal(T.formatContextUsage(64000, 128000), "50.0%/128k");
  assert.equal(T.formatContextUsage(500000, 1000000), "50.0%/1.0M");

  assert.deepEqual(
    T.formatUsageSegments({
      model: "m",
      toolCount: 1,
      inputTokens: 1200,
      outputTokens: 340,
      cacheReadTokens: 50,
      cacheWriteTokens: 20,
      contextTokens: 1000,
      cost: 0.0123,
    }),
    ["↑1.2k", "↓340", "R50", "W20", "$0.012"],
  );
  assert.deepEqual(
    T.formatUsageSegments({
      model: null,
      toolCount: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      contextTokens: 0,
      cost: 0,
    }),
    [],
  );
});

test("widgetIcon cobre todos os kinds", () => {
  for (const kind of ["active", "running", "stalled", "waiting", "starting", "outro"]) {
    const icon = T.widgetIcon(kind);
    assert.match(icon, /[⟳○]/);
  }
});

test("getShellReadyDelayMs respeita env e fallback", () => {
  delete process.env.PI_SUBAGENT_SHELL_READY_DELAY_MS;
  assert.equal(T.getShellReadyDelayMs(), 500);
  process.env.PI_SUBAGENT_SHELL_READY_DELAY_MS = "nope";
  assert.equal(T.getShellReadyDelayMs(), 500);
  process.env.PI_SUBAGENT_SHELL_READY_DELAY_MS = "-1";
  assert.equal(T.getShellReadyDelayMs(), 500);
  process.env.PI_SUBAGENT_SHELL_READY_DELAY_MS = "0";
  assert.equal(T.getShellReadyDelayMs(), 0);
  process.env.PI_SUBAGENT_SHELL_READY_DELAY_MS = "250";
  assert.equal(T.getShellReadyDelayMs(), 250);
  process.env.PI_SUBAGENT_SHELL_READY_DELAY_MS = "0";
});

test("borderLine, borderTop, borderBottom e linhas do widget", () => {
  assert.equal(T.borderLine("a", "b", 0), "");
  assert.match(T.borderLine("a", "b", 1), /│/);
  const normal = T.borderLine("left", "right", 20);
  assert.match(normal, /left/);
  assert.match(normal, /right/);
  const longRight = T.borderLine("left", "right-muito-longo-que-nao-cabe", 10);
  assert.match(longRight, /right/);
  const longLeft = T.borderLine("left-muito-longo-que-nao-cabe", "r", 12);
  assert.match(longLeft, /r/);

  const lines = T.renderSubagentWidgetLines(
    [
      makeRunning({ name: "alpha", agent: "Explore", startTime: Date.now() - 65000 }),
      makeRunning({ id: "run-2", name: "beta", cli: "claude" }),
    ],
    80,
  );
  assert.ok(lines.length >= 4);
  assert.ok(lines.some((l: string) => l.includes("alpha")));
  assert.ok(lines.some((l: string) => l.includes("(Explore)")));
  assert.ok(lines.some((l: string) => l.includes("beta")));
});

test("formatWidgetRightLabel cobre starting/running/active/waiting/stalled", () => {
  assert.equal(T.formatWidgetRightLabel(makeSnapshot({ kind: "starting" })), " starting… ");
  assert.equal(
    T.formatWidgetRightLabel(makeSnapshot({ kind: "running", elapsedText: "12s" })),
    " running 12s ",
  );
  assert.equal(
    T.formatWidgetRightLabel(
      makeSnapshot({
        kind: "active",
        activityLabel: "bash",
        activeDurationText: "5s",
      }),
    ),
    " active · bash 5s ",
  );
  assert.equal(
    T.formatWidgetRightLabel(
      makeSnapshot({
        kind: "active",
        activeScope: "provider",
        activeDurationText: null,
      }),
    ),
    " active · provider ",
  );
  assert.equal(T.formatWidgetRightLabel(makeSnapshot({ kind: "active" })), " active ");
  assert.equal(
    T.formatWidgetRightLabel(
      makeSnapshot({
        kind: "waiting",
        waitingDurationText: "3s",
        statusLabel: "done",
      }),
    ),
    " waiting 3s · done ",
  );
  assert.equal(T.formatWidgetRightLabel(makeSnapshot({ kind: "waiting" })), " waiting ");
  assert.equal(
    T.formatWidgetRightLabel(
      makeSnapshot({
        kind: "stalled",
        statusLabel: "missing activity",
        snapshotProblemText: "1m",
      }),
    ),
    " stalled · missing activity 1m ",
  );
  assert.equal(T.formatWidgetRightLabel(makeSnapshot({ kind: "stalled" })), " stalled ");
});

// ── Descoberta de agentes ──────────────────────────────────────────────────

test("loadAgentDefaults e discoverAgentDefinitions leem project/global/bundled", () => {
  const agentDir = tempDir("agent-dir");
  const project = tempDir("project");
  process.env.PI_CODING_AGENT_DIR = agentDir;
  process.chdir(project);

  mkdirSync(join(agentDir, "agents"), { recursive: true });
  writeFileSync(
    join(agentDir, "agents", "custom-global.md"),
    `---
name: custom-global
description: Global agent
model: openai/gpt-4o
tools: read, bash
system-prompt: replace
skill: git, lint
thinking: high
subagent_agents: Explore, Plan
auto-exit: true
interactive: false
session-mode: lineage-only
cwd: /tmp
cli: claude
disable-model-invocation: true
---
You are the global agent.
`,
    "utf8",
  );
  writeFileSync(join(agentDir, "agents", "broken.md"), "no frontmatter here", "utf8");

  mkdirSync(join(project, ".pi", "agents"), { recursive: true });
  writeFileSync(
    join(project, ".pi", "agents", "project-agent.md"),
    `---
name: project-agent
description: Project agent
system-prompt: append
skills: test, docs
session-mode: fork
auto-exit: false
interactive: true
---
Project body.
`,
    "utf8",
  );
  writeFileSync(
    join(project, ".pi", "agents", "Explore.md"),
    `---
name: Explore
description: Project override
tools: read
---
Override body.
`,
    "utf8",
  );

  const globalDef = T.loadAgentDefaults("custom-global");
  assert.equal(globalDef.description, "Global agent");
  assert.equal(globalDef.model, "openai/gpt-4o");
  assert.equal(globalDef.tools, "read, bash");
  assert.equal(globalDef.systemPromptMode, "replace");
  assert.equal(globalDef.skills, "git, lint");
  assert.equal(globalDef.thinking, "high");
  assert.deepEqual(globalDef.subagentAgents, ["Explore", "Plan"]);
  assert.equal(globalDef.autoExit, true);
  assert.equal(globalDef.interactive, false);
  assert.equal(globalDef.sessionMode, "lineage-only");
  assert.equal(globalDef.cwd, "/tmp");
  assert.equal(globalDef.cli, "claude");
  assert.equal(globalDef.disableModelInvocation, true);
  assert.equal(globalDef.body, "You are the global agent.");

  const projectDef = T.loadAgentDefaults("project-agent");
  assert.equal(projectDef.description, "Project agent");
  assert.equal(projectDef.systemPromptMode, "append");
  assert.equal(projectDef.skills, "test, docs");
  assert.equal(projectDef.sessionMode, "fork");
  assert.equal(projectDef.autoExit, false);
  assert.equal(projectDef.interactive, true);
  assert.equal(projectDef.body, "Project body.");

  const override = T.loadAgentDefaults("Explore");
  assert.equal(override.description, "Project override");
  assert.equal(T.loadAgentDefaults("broken"), null);
  assert.equal(T.loadAgentDefaults("does-not-exist"), null);

  const discovered = T.discoverAgentDefinitions();
  const byName = new Map(discovered.map((a: any) => [a.name, a]));
  assert.equal(byName.get("custom-global")?.source, "global");
  assert.equal(byName.get("project-agent")?.source, "project");
  assert.equal(byName.get("Explore")?.source, "project");
  assert.equal(byName.get("Plan")?.source, "package");
  assert.equal(byName.get("custom-global")?.disableModelInvocation, true);
});

test("resolveEffectiveSessionMode, resolveLaunchBehavior e resolveEffectiveInteractive", () => {
  assert.equal(T.resolveEffectiveSessionMode({}, null), "standalone");
  assert.equal(T.resolveEffectiveSessionMode({}, { sessionMode: "fork" }), "fork");
  assert.equal(T.resolveEffectiveSessionMode({}, { sessionMode: "lineage-only" }), "lineage-only");

  assert.deepEqual(T.resolveLaunchBehavior({}, null), {
    sessionMode: "standalone",
    seededSessionMode: null,
    inheritsConversationContext: false,
    taskDelivery: "artifact",
  });
  assert.deepEqual(T.resolveLaunchBehavior({}, { sessionMode: "lineage-only" }), {
    sessionMode: "lineage-only",
    seededSessionMode: "lineage-only",
    inheritsConversationContext: false,
    taskDelivery: "artifact",
  });
  assert.deepEqual(T.resolveLaunchBehavior({}, { sessionMode: "fork" }), {
    sessionMode: "fork",
    seededSessionMode: "fork",
    inheritsConversationContext: true,
    taskDelivery: "direct",
  });

  assert.equal(T.resolveEffectiveInteractive({}, null), true);
  assert.equal(T.resolveEffectiveInteractive({}, { autoExit: true }), false);
  assert.equal(T.resolveEffectiveInteractive({}, { autoExit: false }), true);
  assert.equal(T.resolveEffectiveInteractive({}, { interactive: true, autoExit: true }), true);
  assert.equal(T.resolveEffectiveInteractive({}, { interactive: false, autoExit: false }), false);
});

// ── Args de launch / sandbox / extensões ───────────────────────────────────

test("buildSubagentToolAllowlist e buildPiPromptArgs", () => {
  assert.equal(T.buildSubagentToolAllowlist(undefined), null);
  assert.equal(T.buildSubagentToolAllowlist(""), null);
  assert.equal(T.buildSubagentToolAllowlist("read, bash"), "read,bash,ask_question");
  assert.equal(
    T.buildSubagentToolAllowlist("read,read,bash", { grantSpawning: true }),
    "read,bash,subagent,subagent_message,subagents_list,ask_question",
  );
  assert.equal(
    T.buildSubagentToolAllowlist("", { grantSpawning: true }),
    "subagent,subagent_message,subagents_list,ask_question",
  );

  assert.deepEqual(
    T.buildPiPromptArgs({ effectiveSkills: undefined, taskDelivery: "artifact", taskArg: "@file" }),
    ["@file"],
  );
  assert.deepEqual(
    T.buildPiPromptArgs({ effectiveSkills: "git, lint", taskDelivery: "direct", taskArg: "task" }),
    ["/skill:git", "/skill:lint", "task"],
  );
  assert.deepEqual(
    T.buildPiPromptArgs({ effectiveSkills: "git, lint", taskDelivery: "artifact", taskArg: "@file" }),
    ["", "/skill:git", "/skill:lint", "@file"],
  );
});

test("resolveProjectTrustOverride só herda no mesmo cwd", () => {
  assert.equal(T.resolveProjectTrustOverride(undefined, null), null);
  assert.equal(T.resolveProjectTrustOverride({ cwd: "/a" }, null), null);
  assert.equal(T.resolveProjectTrustOverride({ cwd: "/a", isProjectTrusted: () => true }, null), true);
  assert.equal(T.resolveProjectTrustOverride({ cwd: "/a", isProjectTrusted: () => false }, null), false);
  assert.equal(T.resolveProjectTrustOverride({ cwd: "/a", isProjectTrusted: () => true }, "/a"), true);
  assert.equal(T.resolveProjectTrustOverride({ cwd: "/a", isProjectTrusted: () => true }, "/b"), null);
});

test("applySandboxToParts escreve identity e reconstrói whitelist", () => {
  const artifactDir = tempDir("artifacts");
  const parts: string[] = ["pi", "--print"];
  T.applySandboxToParts(
    parts,
    {
      agent: "worker",
      toolAllowlist: "read,safe_bash,subagent,ferramenta-inexistente",
      model: "anthropic/claude-3",
      thinking: "high",
      systemPromptMode: "replace",
      identity: "You are a worker.",
      spawnable: ["Explore"],
      autoExit: true,
      cwd: null,
      agentDir: null,
      projectTrust: true,
    },
    { artifactDir, name: "Worker Name!" },
  );
  assert.ok(parts.includes("--approve"));
  assert.equal(parts.includes("--no-approve"), false);
  assert.ok(parts.includes("--model"));
  assert.ok(parts.includes("'anthropic/claude-3:high'"));
  assert.ok(parts.includes("--system-prompt"));
  assert.ok(parts.includes("--no-extensions"));
  assert.ok(parts.includes("--tools"));
  assert.ok(parts.includes("-e"));
  const contextDir = join(artifactDir, "context");
  const files = readdirSync(contextDir);
  assert.equal(files.length, 1);
  assert.match(files[0], /worker-name-sysprompt-.*\.md$/);
  assert.equal(readFileSync(join(contextDir, files[0]), "utf8"), "You are a worker.");

  const parts2: string[] = ["pi"];
  T.applySandboxToParts(
    parts2,
    {
      agent: null,
      toolAllowlist: null,
      model: null,
      thinking: null,
      systemPromptMode: "append",
      identity: "Appended identity",
      spawnable: null,
      autoExit: false,
      cwd: null,
      agentDir: null,
      projectTrust: false,
    },
    { artifactDir, name: "!!!" },
  );
  assert.ok(parts2.includes("--append-system-prompt"));
  assert.ok(parts2.includes("--no-approve"));
  assert.equal(parts2.includes("--approve"), false);
  assert.equal(parts2.includes("--no-extensions"), false);
  const files2 = readdirSync(contextDir);
  assert.ok(files2.some((f) => f.startsWith("subagent-sysprompt-")));
});

test("getToolExtensionPath e registerToolExtension", () => {
  const agentDir = tempDir("agent-ext");
  process.env.PI_CODING_AGENT_DIR = agentDir;

  assert.equal(T.getToolExtensionPath("read"), undefined);
  assert.ok(T.getToolExtensionPath("subagent")?.endsWith("/pi/subagents/index.ts"));
  assert.ok(T.getToolExtensionPath("subagents_list")?.endsWith("/pi/subagents/index.ts"));
  assert.ok(T.getToolExtensionPath("safe_bash")?.endsWith("/pi/subagents/tools/safe-bash.ts"));

  // web_fetch sem extensão no agentDir cai no arquivo único do pacote.
  const webFetchFallback = T.getToolExtensionPath("web_fetch");
  assert.ok(webFetchFallback?.endsWith("/pi/extensions/web-fetch.ts"));

  // web_search sem extensão local cai no pacote npm pi-web-access do agentDir.
  const npmWebDir = join(agentDir, "npm", "node_modules", "pi-web-access", "dist");
  mkdirSync(npmWebDir, { recursive: true });
  writeFileSync(join(npmWebDir, "index.js"), "export {};\n", "utf8");
  assert.equal(T.getToolExtensionPath("web_search"), npmWebDir);

  // web_search configurada no agentDir é preferida ao pacote npm.
  const webSearchDir = join(agentDir, "extensions", "web-search");
  mkdirSync(webSearchDir, { recursive: true });
  const webSearchFile = join(webSearchDir, "index.ts");
  writeFileSync(webSearchFile, "export {};\n", "utf8");
  assert.equal(T.getToolExtensionPath("web_search"), webSearchFile);

  assert.equal(T.getToolExtensionPath("ferramenta_totalmente_desconhecida"), undefined);

  const customFile = join(tempDir("custom-ext"), "index.ts");
  writeFileSync(customFile, "export {};\n", "utf8");
  const customName = `test_custom_tool_${Date.now()}`;
  mod.registerToolExtension(customName, customFile);
  assert.equal(T.getToolExtensionPath(customName), customFile);
  // idempotente com o mesmo arquivo
  mod.registerToolExtension(customName, customFile);
  assert.throws(() => mod.registerToolExtension(customName, `${customFile}.other`), /already registered/);
  assert.throws(() => mod.registerToolExtension("read", customFile), /built-in/);
  assert.throws(() => mod.registerToolExtension("subagent_message", customFile), /spawning/);

  // vídeo_extract conhecido sem arquivo no disco cai no registro em runtime.
  mod.registerToolExtension("video_extract", customFile);
  assert.equal(T.getToolExtensionPath("video_extract"), customFile);
});

// ── Observação de atividade/status ─────────────────────────────────────────

test("observeRunningSubagent cobre claude, missing/invalid/wrong-id e scopes", () => {
  const claude = makeRunning({ cli: "claude" });
  const claudeState = claude.statusState;
  T.observeRunningSubagent(claude);
  assert.equal(claude.statusState, claudeState);

  const noFile = makeRunning({ id: "r-missing" });
  T.observeRunningSubagent(noFile, 1000);
  assert.equal(noFile.activityRead.ok, false);
  assert.equal(noFile.activityRead.reason, "missing");
  assert.equal(noFile.statusState.snapshotState, "missing");

  const wrongIdFile = join(tempDir("act-wrong"), "act.json");
  writeFileSync(wrongIdFile, JSON.stringify(validActivity("other-id")), "utf8");
  const wrong = makeRunning({ id: "r-wrong", activityFile: wrongIdFile });
  T.observeRunningSubagent(wrong, 1000);
  assert.equal(wrong.activityRead.reason, "wrong-id");
  assert.equal(wrong.statusState.snapshotState, "wrong-id");

  const invalidFile = join(tempDir("act-invalid"), "act.json");
  writeFileSync(invalidFile, "{ nope", "utf8");
  const invalid = makeRunning({ id: "r-invalid", activityFile: invalidFile });
  T.observeRunningSubagent(invalid, 1000);
  assert.equal(invalid.activityRead.reason, "invalid");
  assert.ok(invalid.activityRead.error);

  for (const [scope, extra] of [
    ["tool", { toolName: "bash" }],
    ["provider", {}],
    ["streaming", {}],
    ["agent", {}],
  ] as const) {
    const file = join(tempDir(`act-${scope}`), "act.json");
    writeFileSync(
      file,
      JSON.stringify(validActivity("r-valid", { activeScope: scope, ...extra })),
      "utf8",
    );
    const ok = makeRunning({ id: "r-valid", activityFile: file });
    T.observeRunningSubagent(ok, 1000);
    assert.equal(ok.activityRead.ok, true);
    assert.equal(ok.activity.phase, "active");
    const expected = scope === "tool" ? "bash" : scope;
    assert.equal(ok.statusState.activityLabel, expected);
  }

  const waitingFile = join(tempDir("act-waiting"), "act.json");
  writeFileSync(
    waitingFile,
    JSON.stringify(
      validActivity("r-waiting", {
        phase: "waiting",
        activeScope: undefined,
        latestEvent: "ask_question",
        toolName: undefined,
      }),
    ),
    "utf8",
  );
  const waiting = makeRunning({ id: "r-waiting", activityFile: waitingFile });
  T.observeRunningSubagent(waiting, 1000);
  assert.equal(waiting.statusState.activityLabel, null);
  assert.equal(waiting.statusState.waitingSinceMs, 1400);
});

// ── Nomes, steer e resolução ───────────────────────────────────────────────

test("uniqueRunningName e resolveRunningByName", () => {
  running().clear();
  T.reservedNames.clear();
  assert.equal(T.uniqueRunningName("worker"), "worker");

  running().set("1", makeRunning({ id: "1", name: "worker" }));
  assert.equal(T.uniqueRunningName("worker"), "worker-2");

  running().set("2", makeRunning({ id: "2", name: "worker-2" }));
  assert.equal(T.uniqueRunningName("worker"), "worker-3");

  T.reservedNames.add("worker-3");
  assert.equal(T.uniqueRunningName("worker"), "worker-4");
  assert.equal(T.uniqueRunningName("worker", new Set(["worker-4"])), "worker-5");

  assert.match(T.resolveRunningByName("").error, /exact display name/);
  assert.match(T.resolveRunningByName("nope").error, /Currently running: worker, worker-2/);

  running().clear();
  assert.match(T.resolveRunningByName("nope").error, /No subagents are currently running/);

  running().set("a", makeRunning({ id: "a", name: "dup" }));
  running().set("b", makeRunning({ id: "b", name: "dup" }));
  assert.match(T.resolveRunningByName("dup").error, /Ambiguous subagent name/);
  assert.equal(T.resolveRunningByName("dup").running, undefined);
  running().delete("b");
  assert.equal(T.resolveRunningByName("dup").running.id, "a");
});

test("steerSubagent, handleSubagentSteer e resolveResultPresentation", () => {
  const delivered: Array<[string, string]> = [];
  const r = makeRunning({ id: "steer-1", name: "worker" });
  assert.deepEqual(
    T.steerSubagent(r, "line1\n  line2", (surface: string, command: string) => {
      delivered.push([surface, command]);
    }),
    { ok: true },
  );
  assert.deepEqual(delivered, [[r.surface, "line1 line2"]]);

  const failing = T.steerSubagent(r, "x", () => {
    throw new Error("boom");
  });
  assert.match(failing.error, /Failed to deliver message to subagent "worker"/);

  running().clear();
  const missing = T.handleSubagentSteer({ name: "worker", message: "  " }, () => {});
  assert.match(missing.content[0].text, /`message` is required/);

  const unknown = T.handleSubagentSteer({ name: "nobody", message: "hi" }, () => {});
  assert.match(unknown.content[0].text, /No running subagent/);

  running().set("steer-1", r);
  const ok = T.handleSubagentSteer({ name: "worker", message: "hello\nworld" }, () => {});
  assert.equal(ok.details.status, "steered");
  assert.equal(ok.details.id, "steer-1");
  assert.equal(r.statusState.currentKind, "waiting");

  const failedSend = T.handleSubagentSteer({ name: "worker", message: "hello" }, () => {
    throw new Error("send failed");
  });
  assert.match(failedSend.content[0].text, /send failed/);
  assert.equal(failedSend.details.id, "steer-1");

  const sessionRef = `\n\nFollow up with subagent_message({ name: "worker", message: "…" })`;
  assert.equal(
    T.resolveResultPresentation(
      { exitCode: 0, elapsed: 3, summary: "ok", sessionFile: "/tmp/s", sessionId: "id" },
      "worker",
    ),
    `Sub-agent "worker" completed (3s).\n\nok${sessionRef}`,
  );
  assert.equal(
    T.resolveResultPresentation(
      { exitCode: 2, elapsed: 4, summary: "falhou", sessionFile: "/tmp/s", sessionId: "id" },
      "worker",
    ),
    `Sub-agent "worker" failed (exit code 2).\n\nfalhou${sessionRef}`,
  );
  const providerError = T.resolveResultPresentation(
    { exitCode: 1, elapsed: 5, summary: "", errorMessage: "network down" },
    "worker",
  );
  assert.match(providerError, /failed after 5s \(provider\/agent error — auto-retry exhausted\)/);
  assert.match(providerError, /Error: network down/);

  assert.deepEqual(T.resolveResumeLaunchBehavior(), { autoExit: true, interactive: false });
});

// ── Tools, renderers e sessão via fake pi ───────────────────────────────────

test("subagents_list execute e renderers das tools", async () => {
  const listed = await execTool("subagents_list", {}, makeCtx().ctx);
  assert.match(listed.content[0].text, /Explore/);
  assert.ok(listed.details.agents.length >= 1);

  const listRenderer = tools.get("subagents_list");
  const empty = listRenderer.renderResult({ details: { agents: [] } }, {}, theme);
  assert.match(empty.render(80).join("\n"), /No subagent definitions found/);
  const listInput = {
    details: {
      agents: [
        {
          name: "Explore",
          source: "project",
          description: "desc",
          model: "anthropic/claude-3",
        },
        { name: "Plan", source: "global" },
      ],
    },
  };
  const populatedCollapsed = listRenderer
    .renderResult(listInput, { expanded: false }, theme)
    .render(80)
    .join("\n");
  assert.match(populatedCollapsed, /2 definitions/);
  assert.doesNotMatch(populatedCollapsed, /Explore/);
  const populated = listRenderer.renderResult(listInput, { expanded: true }, theme);
  const renderedList = populated.render(80).join("\n");
  assert.match(renderedList, /Explore/);
  assert.match(renderedList, /\(project\)/);
  assert.match(renderedList, /anthropic\/claude-3/);

  const sub = tools.get("subagent");
  const call1 = sub.renderCall({}, theme).render(80).join("\n");
  assert.match(call1, /unnamed/);
  const call2 = sub
    .renderCall(
      {
        agent: "Explore",
        name: "recon",
        cwd: "/tmp/proj",
        task: `${"x".repeat(120)}\nsecond line`,
      },
      theme,
    )
    .render(80)
    .join("\n");
  assert.match(call2, /recon/);
  assert.match(call2, /\(Explore\)/);
  assert.match(call2, /in \/tmp\/proj/);
  assert.match(call2, /\(2 lines\)/);
  const call3 = sub
    .renderCall({ agent: "Plan", name: "Plan", task: "\nfoo" }, theme)
    .render(80)
    .join("\n");
  assert.match(call3, /Plan/);
  const started = sub
    .renderResult({ details: { status: "started", name: "recon" } }, {}, theme)
    .render(80)
    .join("\n");
  assert.match(started, /started/);
  const fallback = sub
    .renderResult({ content: [{ text: "texto" }], details: {} }, {}, theme)
    .render(80)
    .join("\n");
  assert.match(fallback, /texto/);

  const msg = tools.get("subagent_message");
  const msgCall = msg.renderCall({ name: "worker" }, theme).render(80).join("\n");
  assert.match(msgCall, /worker/);
  const msgDefaultCall = msg.renderCall({}, theme).render(80).join("\n");
  assert.match(msgDefaultCall, /unknown/);
  const steered = msg
    .renderResult({ details: { status: "steered", name: "worker" } }, {}, theme)
    .render(80)
    .join("\n");
  assert.match(steered, /message delivered/);
  const resumed = msg
    .renderResult({ details: { status: "started", name: "worker" } }, {}, theme)
    .render(80)
    .join("\n");
  assert.match(resumed, /resumed/);
  const msgFallback = msg
    .renderResult({ content: [{ text: "err" }], details: {} }, {}, theme)
    .render(80)
    .join("\n");
  assert.match(msgFallback, /err/);
});

test("subagent e subagent_message: validações e mux indisponível", async () => {
  setFakePath();
  const baseCtx = makeCtx({ sessionFile: null }).ctx;

  const missingAgent = await execTool("subagent", { task: "t" }, baseCtx);
  assert.equal(missingAgent.details.error, "agent required");
  assert.match(missingAgent.content[0].text, /Available agents:/);

  const unknownAgent = await execTool("subagent", { agent: "nope", task: "t" }, baseCtx);
  assert.equal(unknownAgent.details.error, "unknown agent");
  assert.match(unknownAgent.content[0].text, /not a known agent/);

  process.env.PI_SUBAGENT_AGENT = "Explore";
  const selfSpawn = await execTool("subagent", { agent: "Explore", task: "t" }, baseCtx);
  assert.equal(selfSpawn.details.error, "self-spawn blocked");
  assert.match(selfSpawn.content[0].text, /do not start another Explore/);
  delete process.env.PI_SUBAGENT_AGENT;

  const noSession = await execTool(
    "subagent",
    { agent: "Explore", task: "t" },
    baseCtx,
  );
  assert.equal(noSession.details.error, "no session file");

  setMuxlessPath();
  const noMux = await execTool("subagent", { agent: "Explore", task: "t" }, baseCtx);
  assert.equal(noMux.details.error, "pi não encontrado no PATH");
  const msgNoMux = await execTool(
    "subagent_message",
    { name: "worker", message: "hi" },
    makeCtx().ctx,
  );
  assert.equal(msgNoMux.details.error, "pi não encontrado no PATH");
});

test("subagent_message: validações de nome, registry e resume recusado", async () => {
  setFakePath();
  const { ctx } = makeCtx({ sessionDir: tempDir("msg-sess"), sessionId: "msg-parent" });

  const blank = await execTool("subagent_message", { name: "   ", message: "hi" }, ctx);
  assert.match(blank.content[0].text, /Provide the subagent/);

  const none = await execTool("subagent_message", { name: "worker", message: "hi" }, ctx);
  assert.match(none.content[0].text, /No subagents have been spawned/);

  const artifactDir = join(ctx.sessionManager.getSessionDir(), "artifacts", "msg-parent");
  const missingSessionPath = join(tempDir("missing-child"), "child.jsonl");
  registerName(artifactDir, "ghost", {
    sessionFile: missingSessionPath,
    sessionId: "ghost-id",
  });
  const knownUnknown = await execTool(
    "subagent_message",
    { name: "another", message: "hi" },
    ctx,
  );
  assert.match(knownUnknown.content[0].text, /Known subagents: ghost/);

  const gone = await execTool("subagent_message", { name: "ghost", message: "hi" }, ctx);
  assert.match(gone.content[0].text, /session file is gone/);

  const sessionPath = join(tempDir("no-loadout"), "child.jsonl");
  writeFileSync(
    sessionPath,
    `${JSON.stringify({ type: "session", version: 3, id: "child-noload", timestamp: "2026-01-01T00:00:00.000Z", cwd: "/tmp" })}\n`,
    "utf8",
  );
  registerName(artifactDir, "noload", { sessionFile: sessionPath, sessionId: "child-noload" });
  const noLoadout = await execTool("subagent_message", { name: "noload", message: "hi" }, ctx);
  assert.match(noLoadout.content[0].text, /no sandbox snapshot found/);

  // Ainda rodando com o mesmo sessionFile → redireciona para steer.
  const runningEntry = makeRunning({
    id: "run-same-file",
    name: "live",
    sessionFile: sessionPath,
    surface: "same-file-surface",
  });
  running().set(runningEntry.id, runningEntry);
  const stillRunning = await execTool(
    "subagent_message",
    { name: "noload", message: "steer this" },
    ctx,
  );
  assert.equal(stillRunning.details.status, "steered");
  assert.equal(stillRunning.details.name, "live");
  rmSync(join(tmpdir(), "pi-subagents-inbox", "same-file-surface"), {
    recursive: true,
    force: true,
  });
  running().clear();

  // Steer direto por nome de um running.
  const live = makeRunning({
    id: "run-live",
    name: "live2",
    surface: "live-surface",
  });
  running().set(live.id, live);
  const steered = await execTool(
    "subagent_message",
    { name: "live2", message: "hello live" },
    ctx,
  );
  assert.equal(steered.details.status, "steered");
  const steerNoMessage = await execTool("subagent_message", { name: "live2", message: "" }, ctx);
  assert.match(steerNoMessage.content[0].text, /`message` is required/);
  rmSync(join(tmpdir(), "pi-subagents-inbox", "live-surface"), {
    recursive: true,
    force: true,
  });
  running().clear();
});

test("subagent launch Pi: sucesso, widget, status refresh e renderers", async () => {
  setFakePath();
  process.env.FAKE_PI_MODE = "launch-success";
  const sessionDir = tempDir("launch-sess");
  const sessionId = "parent-launch";
  const { ctx } = makeCtx({ sessionDir, sessionId, sessionFile: join(tempDir("parent"), "p.jsonl") });

  const widgetCalls: any[] = [];
  const uiCtx = {
    ...ctx,
    hasUI: true,
    isProjectTrusted: () => true,
    ui: {
      ...ctx.ui,
      setWidget(id: string, factory: any, opts: any) {
        widgetCalls.push({ id, factory, opts });
      },
    },
  };
  if (sessionStart) sessionStart({}, uiCtx);

  // Um subagent sintético já parado para acionar a transição do status interval.
  const staleStart = Date.now() - 120000;
  const stale = makeRunning({
    id: "stale-run",
    name: "stale",
    startTime: staleStart,
    surface: "stale-surface",
  });
  stale.statusState = {
    ...createStatusState({ source: "pi", startTimeMs: staleStart }),
    firstObservationAtMs: staleStart,
  };
  running().set(stale.id, stale);

  const result = await execTool(
    "subagent",
    { agent: "Explore", task: "find something" },
    uiCtx,
  );
  assert.equal(result.details.status, "started");
  assert.equal(result.details.name, "Explore");
  assert.match(readFileSync(result.details.launchScriptFile, "utf8"), /--approve/);

  const statusMsg = await waitForMessage(
    (entry) => entry.message.customType === "subagent_status",
  );
  assert.match(statusMsg.message.content, /stale/);
  assert.ok(Array.isArray(statusMsg.message.details.lines));

  const resultMsg = await waitForMessage(
    (entry) => entry.message.customType === "subagent_result",
  );
  assert.match(resultMsg.message.content, /All done from fake pi/);
  assert.equal(resultMsg.message.details.name, "Explore");
  assert.ok(resultMsg.message.details.stats);

  assert.ok(widgetCalls.some((c) => c.id === "subagent-status" && c.factory));
  const factoryEntry = widgetCalls.find((c) => c.factory);
  const widget = factoryEntry.factory({}, theme);
  widget.invalidate();
  assert.ok(widget.render(80).length > 0);

  const renderer = renderers.get("subagent_result");
  assert.equal(renderer({ content: "", details: undefined }, {}, theme), undefined);

  const stats = {
    model: "anthropic/claude-3",
    toolCount: 3,
    inputTokens: 1200,
    outputTokens: 340,
    cacheReadTokens: 50,
    cacheWriteTokens: 20,
    contextTokens: 190000,
    cost: 0.012,
  };
  const success = renderer(
    {
      content: `Sub-agent "worker" completed (2s).\n\nResumo linha 1\nlinha 2\nlinha 3\nlinha 4\nlinha 5\nlinha 6\nlinha 7${`\n\nFollow up with subagent_message({ name: "worker", message: "…" })`}`,
      details: {
        name: "worker",
        agent: "Explore",
        exitCode: 0,
        elapsed: 2,
        sessionFile: "/tmp/session.jsonl",
        stats,
      },
    },
    { expanded: false },
    theme,
  );
  const collapsed = success.render(80).join("\n");
  assert.match(collapsed, /to expand/);
  assert.doesNotMatch(collapsed, /Resumo linha 1/);

  assert.deepEqual(
    success.handleMouse({ type: "click", button: "left", x: 0, y: 0, width: 80, height: 10 }),
    { handled: true },
  );
  const clickedOpen = success.render(80).join("\n");
  assert.match(clickedOpen, /Resumo linha 1/);
  assert.match(clickedOpen, /linha 7/);
  assert.match(clickedOpen, /to collapse/);
  success.handleMouse({ type: "click", button: "left", x: 0, y: 0, width: 80, height: 10 });
  assert.doesNotMatch(success.render(80).join("\n"), /Resumo linha 1/);

  const expanded = renderer(
    {
      content: `Sub-agent "worker" completed (2s).\n\nResumo\n\nFollow up with subagent_message({ name: "worker", message: "…" })`,
      details: {
        name: "worker",
        exitCode: 0,
        elapsed: 2,
        sessionFile: "/tmp/session.jsonl",
        stats: { ...stats, contextTokens: 150000 },
      },
    },
    { expanded: true },
    theme,
  ).render(80).join("\n");
  assert.match(expanded, /Session file: \/tmp\/session.jsonl/);
  assert.match(expanded, /Follow up:/);

  const successNoStats = renderer(
    {
      content: `Sub-agent "worker" completed (2s).\n\nSó resumo`,
      details: { name: "worker", exitCode: 0, elapsed: 2 },
    },
    { expanded: true },
    theme,
  ).render(80).join("\n");
  assert.match(successNoStats, /Só resumo/);

  const warn = renderer(
    {
      content: `Sub-agent "worker" completed (2s).\n\nx`,
      details: { name: "worker", exitCode: 0, elapsed: 2, stats: { ...stats, contextTokens: 150000 } },
    },
    { expanded: false },
    theme,
  ).render(80).join("\n");
  assert.match(warn, /75\.0%\/200k/);

  const failedProvider = renderer(
    {
      content:
        `Sub-agent "worker" failed after 2s (provider/agent error — auto-retry exhausted).\n\nError: boom\n\nnada` +
        `\n\nFollow up with subagent_message({ name: "worker", message: "…" })`,
      details: {
        name: "worker",
        exitCode: 1,
        elapsed: 2,
        errorMessage: "boom",
        sessionFile: "/tmp/session.jsonl",
      },
    },
    { expanded: true },
    theme,
  ).render(80).join("\n");
  assert.match(failedProvider, /failed \(provider\/agent error\)/);

  const failedExit = renderer(
    {
      content: `Sub-agent "worker" failed (exit code 3).\n\nfalhou`,
      details: { name: "worker", exitCode: 3, elapsed: 4 },
    },
    { expanded: false },
    theme,
  ).render(80).join("\n");
  assert.match(failedExit, /failed \(exit 3\)/);

  if (sessionShutdown) sessionShutdown({}, uiCtx);
});

test("subagent launch claude cobre caminho claude e copyClaudeSession", async () => {
  setFakePath();
  const project = tempDir("claude-project");
  const agentDir = tempDir("claude-agent");
  process.env.PI_CODING_AGENT_DIR = agentDir;
  process.chdir(project);
  mkdirSync(join(project, ".pi", "agents"), { recursive: true });
  writeFileSync(
    join(project, ".pi", "agents", "claude-test.md"),
    `---
name: claude-test
description: Agente Claude
model: anthropic/claude-3
auto-exit: true
cli: claude
cwd: ${project}
---
Você é o agente Claude de teste.
`,
    "utf8",
  );
  const transcript = join(tempDir("claude-transcript"), "transcript.jsonl");
  writeFileSync(transcript, '{"type":"message"}\n', "utf8");
  process.env.FAKE_CLAUDE_TRANSCRIPT_SRC = transcript;

  const { ctx } = makeCtx({
    sessionDir: tempDir("claude-sess"),
    sessionId: "parent-claude",
    sessionFile: join(tempDir("parent-claude"), "p.jsonl"),
    cwd: project,
  });
  if (sessionStart) sessionStart({}, { ...ctx, hasUI: false });

  const result = await execTool(
    "subagent",
    { agent: "claude-test", task: "diga oi", name: "claude-run" },
    ctx,
  );
  assert.equal(result.details.status, "started");
  const resultMsg = await waitForMessage(
    (entry) =>
      entry.message.customType === "subagent_result" &&
      entry.message.details?.name === "claude-run",
  );
  assert.match(resultMsg.message.content, /claude summary from sentinel/);
  assert.ok(resultMsg.message.details.claudeSessionId);
  const copied = join(
    HOME,
    ".pi",
    "agent",
    "sessions",
    "claude-code",
    resultMsg.message.details.claudeSessionId,
  );
  assert.equal(readFileSync(copied, "utf8"), '{"type":"message"}\n');

  // Sem saída: fallback de summary do claude.
  process.env.FAKE_CLAUDE_NOOUTPUT = "1";
  const result2 = await execTool(
    "subagent",
    { agent: "claude-test", task: "sem saida", name: "claude-empty" },
    ctx,
  );
  assert.equal(result2.details.status, "started");
  const resultMsg2 = await waitForMessage(
    (entry) =>
      entry.message.customType === "subagent_result" &&
      entry.message.details?.name === "claude-empty",
  );
  assert.match(resultMsg2.message.content, /Claude Code exited without output/);
});

test("subagent launch Pi: erro de provider via sidecar", async () => {
  setFakePath();
  process.env.FAKE_PI_MODE = "error";
  const { ctx } = makeCtx({
    sessionDir: tempDir("err-sess"),
    sessionId: "parent-err",
    sessionFile: join(tempDir("parent-err"), "p.jsonl"),
  });
  const result = await execTool(
    "subagent",
    { agent: "Explore", task: "vai falhar", name: "err-run" },
    ctx,
  );
  assert.equal(result.details.status, "started");
  const resultMsg = await waitForMessage(
    (entry) =>
      entry.message.customType === "subagent_result" &&
      entry.message.details?.name === "err-run",
  );
  assert.match(resultMsg.message.content, /provider down/);
  assert.match(resultMsg.message.content, /provider\/agent error/);
  assert.equal(resultMsg.message.details.errorMessage, "provider down");
});

test("subagent_message resume: réplay de sandbox e watcher", async () => {
  setFakePath();
  process.env.FAKE_PI_MODE = "resume";
  const agentDir = tempDir("resume-agent");
  process.env.PI_CODING_AGENT_DIR = agentDir;
  const project = tempDir("resume-project");
  process.chdir(project);
  const sessionDir = tempDir("resume-sess");
  const parentId = "parent-resume";
  const artifactDir = join(sessionDir, "artifacts", parentId);
  const sessionPath = join(tempDir("resume-child"), "child.jsonl");
  writeFileSync(
    sessionPath,
    [
      JSON.stringify({
        type: "session",
        version: 3,
        id: "child-resume-id",
        timestamp: "2026-01-01T00:00:00.000Z",
        cwd: project,
      }),
      JSON.stringify({
        type: "message",
        id: "m1",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "anterior" }],
        },
      }),
    ].join("\n") + "\n",
    "utf8",
  );
  registerName(artifactDir, "worker-resume", {
    sessionFile: sessionPath,
    sessionId: "child-resume-id",
  });
  writeSubagentLoadout(sessionPath, {
    agent: "worker",
    toolAllowlist: "read,safe_bash,ask_question",
    model: "anthropic/claude-3",
    thinking: "low",
    systemPromptMode: "append",
    identity: "Identidade do worker.",
    spawnable: ["Explore"],
    autoExit: true,
    cwd: project,
    agentDir,
    projectTrust: true,
  });

  const { ctx } = makeCtx({
    sessionDir,
    sessionId: parentId,
    sessionFile: join(tempDir("parent-resume-file"), "p.jsonl"),
    cwd: project,
  });
  if (sessionStart) sessionStart({}, { ...ctx, hasUI: false });

  const result = await execTool(
    "subagent_message",
    { name: "worker-resume", message: "continuar tarefa" },
    ctx,
  );
  assert.equal(result.details.status, "started");
  assert.equal(result.details.name, "worker-resume");
  assert.equal(result.details.sessionId, "child-resume-id");

  const resultMsg = await waitForMessage(
    (entry) =>
      entry.message.customType === "subagent_result" &&
      entry.message.details?.name === "worker-resume",
  );
  assert.match(resultMsg.message.content, /Resumed from fake pi/);
  assert.equal(resultMsg.message.details.sessionId, "child-resume-id");

  // O loadout foi reaplicado nos artefatos (script de resume e mensagem).
  const scriptsDir = join(artifactDir, "subagent-scripts");
  const resumeScript = readdirSync(scriptsDir).find((f) => f.includes("worker-resume-resume"));
  assert.ok(resumeScript);
  assert.match(readFileSync(join(scriptsDir, resumeScript), "utf8"), /--approve/);
  const resumeMsgDir = join(artifactDir, "subagent-resume");
  assert.ok(readdirSync(resumeMsgDir).some((f) => f.includes("worker-resume")));
  const contextDir = join(artifactDir, "context");
  assert.ok(readdirSync(contextDir).some((f) => f.startsWith("worker-resume-sysprompt-")));
});

test("subagent_message resume sem mensagem e sem output", async () => {
  setFakePath();
  process.env.FAKE_PI_MODE = "resume-nooutput";
  const sessionDir = tempDir("resume2-sess");
  const parentId = "parent-resume2";
  const artifactDir = join(sessionDir, "artifacts", parentId);
  const sessionPath = join(tempDir("resume2-child"), "child.jsonl");
  writeFileSync(
    sessionPath,
    JSON.stringify({
      type: "session",
      version: 3,
      id: "child-resume-2",
      timestamp: "2026-01-01T00:00:00.000Z",
      cwd: "/tmp",
    }) + "\n",
    "utf8",
  );
  registerName(artifactDir, "worker2", { sessionFile: sessionPath, sessionId: null });
  writeSubagentLoadout(sessionPath, {
    agent: null,
    toolAllowlist: null,
    model: null,
    thinking: null,
    systemPromptMode: null,
    identity: null,
    spawnable: null,
    autoExit: false,
    cwd: null,
    agentDir: null,
  });
  const { ctx } = makeCtx({
    sessionDir,
    sessionId: parentId,
    sessionFile: join(tempDir("parent-resume2"), "p.jsonl"),
  });
  if (sessionStart) sessionStart({}, { ...ctx, hasUI: false });
  const result = await execTool(
    "subagent_message",
    { name: "worker2", message: "" },
    ctx,
  );
  assert.equal(result.details.status, "started");
  const resultMsg = await waitForMessage(
    (entry) => entry.message.customType === "subagent_result" && entry.message.details?.name === "worker2",
  );
  assert.match(resultMsg.message.content, /Resumed session exited without new output/);
});

test("renderers de subagent_status e subagent_question", () => {
  const statusRenderer = renderers.get("subagent_status");
  assert.equal(statusRenderer({ details: undefined }, {}, theme), undefined);
  assert.equal(statusRenderer({ details: { lines: [], overflow: 0 } }, {}, theme), undefined);
  const statusComp = statusRenderer(
    { details: { lines: ["linha 1", "linha 2"], overflow: 2 } },
    { expanded: false },
    theme,
  );
  const statusOut = statusComp.render(60).join("\n");
  assert.match(statusOut, /Subagent status/);
  assert.match(statusOut, /to expand/);
  assert.doesNotMatch(statusOut, /linha 1/);
  statusComp.handleMouse({ type: "click", button: "left", x: 0, y: 0, width: 60, height: 10 });
  const statusClicked = statusComp.render(60).join("\n");
  assert.match(statusClicked, /linha 1/);
  assert.match(statusClicked, /linha 2/);
  assert.match(statusClicked, /\+2 more running/);
  assert.match(statusClicked, /to collapse/);
  const statusExpanded = statusRenderer(
    { details: { lines: ["linha"], overflow: 0 } },
    { expanded: true },
    theme,
  ).render(60).join("\n");
  assert.match(statusExpanded, /linha/);
  assert.equal(statusExpanded.includes("to expand"), false);

  const qRenderer = renderers.get("subagent_question");
  assert.equal(qRenderer({ details: undefined }, {}, theme), undefined);
  const qComp = qRenderer(
    {
      content: "ignored",
      details: {
        name: "worker",
        agent: "Explore",
        question: "primeira pergunta\nsegunda linha",
      },
    },
    { expanded: false },
    theme,
  );
  const qCollapsed = qComp.render(60).join("\n");
  assert.match(qCollapsed, /worker/);
  assert.match(qCollapsed, /\(Explore\)/);
  assert.match(qCollapsed, /primeira pergunta/);
  assert.doesNotMatch(qCollapsed, /segunda linha/);
  assert.match(qCollapsed, /to expand/);
  qComp.handleMouse({ type: "click", button: "left", x: 0, y: 0, width: 60, height: 10 });
  const qClicked = qComp.render(60).join("\n");
  assert.match(qClicked, /segunda linha/);
  assert.match(qClicked, /Reply:/);
  const qExpanded = qRenderer(
    { details: { question: "pergunta completa" } },
    { expanded: true },
    theme,
  ).render(60).join("\n");
  assert.match(qExpanded, /pergunta completa/);
  assert.match(qExpanded, /Reply:/);
});

test("comandos /subagent e /subagents", async () => {
  const project = tempDir("cmd-project");
  const agentDir = tempDir("cmd-agent");
  process.env.PI_CODING_AGENT_DIR = agentDir;
  process.chdir(project);

  const notify: Array<[string, string]> = [];
  const ctxBase: any = {
    hasUI: false,
    ui: {
      notify(message: string, level: string) {
        notify.push([message, level]);
      },
      async select() {
        return undefined;
      },
      async custom() {
        return undefined;
      },
    },
    sessionManager: {
      getSessionFile: () => null,
      getSessionId: () => "cmd",
      getSessionDir: () => project,
    },
    cwd: project,
  };

  const subagentCmd = commands.get("subagent").handler;
  await subagentCmd("", ctxBase);
  assert.match(notify.at(-1)![0], /Usage:/);

  await subagentCmd("naoexiste tarefa", ctxBase);
  assert.match(notify.at(-1)![0], /not found/);

  const Explore = T.discoverAgentDefinitions().find((a: any) => a.name === "Explore");
  assert.ok(Explore);
  const agent = "Explore";
  await subagentCmd(`${agent}`, ctxBase);
  assert.match(userMessages.at(-1)!, /Use subagent with agent: "Explore"/);
  assert.match(userMessages.at(-1)!, /Wait for instructions/);
  await subagentCmd(`${agent} faca algo`, ctxBase);
  assert.match(userMessages.at(-1)!, /faca algo/);

  const subagentsCmd = commands.get("subagents").handler;

  // Sem UI.
  await subagentsCmd("", ctxBase);
  assert.equal(notify.at(-1)![1], "warning");
  assert.match(notify.at(-1)![0], /modo interativo/);

  // Config local inválida + sai no primeiro select.
  mkdirSync(join(project, ".pi"), { recursive: true });
  writeFileSync(join(project, ".pi", "subagents.json"), "{ nope", "utf8");
  const notifications1: Array<[string, string]> = [];
  const { ctx: ctx1 } = makeCtx({
    hasUI: true,
    selects: [undefined],
    notifications: notifications1,
    cwd: project,
  });
  process.chdir(project);
  await subagentsCmd("", ctx1);
  assert.ok(notifications1.some(([m, l]) => l === "warning" && /JSON inválido/.test(m)));

  // Limpar escolha: config local válida, global inválida.
  const localConfig = join(project, ".pi", "subagents.json");
  writeFileSync(
    localConfig,
    JSON.stringify({ models: { Explore: "local/modelo" } }),
    "utf8",
  );
  const globalConfig = join(agentDir, "subagents.json");
  writeFileSync(globalConfig, "{ quebrado", "utf8");
  const notifications2: Array<[string, string]> = [];
  const labelClear = "Explore — local/modelo (local)";
  const { ctx: ctx2 } = makeCtx({
    hasUI: true,
    selects: [labelClear, "Limpar escolha (voltar ao frontmatter)", undefined],
    notifications: notifications2,
    cwd: project,
  });
  process.chdir(project);
  await subagentsCmd("", ctx2);
  assert.ok(notifications2.some(([m]) => /limpo/.test(m)));
  assert.deepEqual(JSON.parse(readFileSync(localConfig, "utf8")), { models: {} });

  // Escolher modelo e salvar no projeto.
  writeFileSync(localConfig, JSON.stringify({ models: {} }), "utf8");
  writeFileSync(globalConfig, JSON.stringify({ models: {} }), "utf8");
  const notifications3: Array<[string, string]> = [];
  const localPath = join(project, ".pi", "subagents.json");
  const { ctx: ctx3 } = makeCtx({
    hasUI: true,
    selects: [
      "Explore — padrão da sessão (none)",
      "Escolher modelo…",
      `Projeto (${localPath})`,
      undefined,
    ],
    customResult: "anthropic/claude-3",
    models: [{ provider: "anthropic", id: "claude-3" }],
    notifications: notifications3,
    cwd: project,
  });
  process.chdir(project);
  await subagentsCmd("", ctx3);
  assert.ok(notifications3.some(([m]) => /salvo/.test(m)));
  assert.deepEqual(JSON.parse(readFileSync(localPath, "utf8")).models, {
    Explore: "anthropic/claude-3",
  });

  // Sem modelos disponíveis.
  writeFileSync(localConfig, JSON.stringify({ models: {} }), "utf8");
  const notifications4: Array<[string, string]> = [];
  const { ctx: ctx4 } = makeCtx({
    hasUI: true,
    selects: [
      "Explore — padrão da sessão (none)",
      "Escolher modelo…",
      undefined,
    ],
    notifications: notifications4,
    cwd: project,
  });
  process.chdir(project);
  await subagentsCmd("", ctx4);
  assert.ok(notifications4.some(([m]) => /Nenhum modelo disponível/.test(m)));

  // pickModel cancelado.
  const notifications5: Array<[string, string]> = [];
  const { ctx: ctx5 } = makeCtx({
    hasUI: true,
    selects: [
      "Explore — padrão da sessão (none)",
      "Escolher modelo…",
      undefined,
    ],
    customResult: undefined,
    models: [{ provider: "anthropic", id: "claude-3" }],
    notifications: notifications5,
    cwd: project,
  });
  process.chdir(project);
  await subagentsCmd("", ctx5);

  // Alvo inválido ao salvar (config local inválida).
  writeFileSync(localConfig, "{ invalido", "utf8");
  const notifications6: Array<[string, string]> = [];
  const { ctx: ctx6 } = makeCtx({
    hasUI: true,
    selects: [
      "Explore — padrão da sessão (none)",
      "Escolher modelo…",
      `Projeto (${localPath})`,
      undefined,
    ],
    customResult: "anthropic/claude-3",
    models: [{ provider: "anthropic", id: "claude-3" }],
    notifications: notifications6,
    cwd: project,
  });
  process.chdir(project);
  await subagentsCmd("", ctx6);
  assert.ok(notifications6.some(([m, l]) => l === "error" && /JSON inválido/.test(m)));
});

// ── Painel interativo dos subagentes ──────────────────────────────────────

async function waitForCondition(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timeout waiting condition");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("resolveResultPresentation e renderer cobrem subagente parado", () => {
  const presentation = T.resolveResultPresentation(
    { summary: "parcial", exitCode: 143, elapsed: 5, stopped: true },
    "worker",
  );
  assert.match(presentation, /stopped by user/);
  assert.match(presentation, /parcial/);

  const renderer = renderers.get("subagent_result");
  const expanded = renderer(
    {
      content: presentation,
      details: { name: "worker", exitCode: 143, elapsed: 5, stopped: true },
    },
    { expanded: true },
    theme,
  )
    .render(80)
    .join("\n");
  assert.match(expanded, /stopped by user/);
  assert.match(expanded, /parcial/);
  assert.match(expanded, /■/);
  assert.doesNotMatch(expanded, /failed/);

  const collapsed = renderer(
    {
      content: presentation,
      details: { name: "worker", exitCode: 143, elapsed: 5, stopped: true },
    },
    { expanded: false },
    theme,
  )
    .render(80)
    .join("\n");
  assert.match(collapsed, /to expand/);
});

test("controller do painel converte, envia mensagem e valida erros", () => {
  const surface = "panel-ctrl-surface";
  const runningEntry = makeRunning({
    id: "panel-run",
    name: "painel",
    surface,
  });
  running().set(runningEntry.id, runningEntry);
  const claudeRun = makeRunning({
    id: "panel-claude",
    name: "claude",
    cli: "claude",
    surface: "panel-claude-surface",
  });
  running().set(claudeRun.id, claudeRun);
  const inbox = join(tmpdir(), "pi-subagents-inbox", surface);
  try {
    const controller = T.createSubagentPanelController();
    const items = controller.list();
    assert.equal(items.length, 2);
    const panelItem = items.find((item: any) => item.id === "panel-run");
    assert.equal(panelItem.name, "painel");
    assert.equal(panelItem.stopRequested, false);
    const claudeItem = items.find((item: any) => item.id === "panel-claude");
    assert.equal(claudeItem.cli, "claude");
    assert.equal(typeof claudeItem.screenOutput, "string");

    assert.match(T.sendSubagentPanelMessage("missing", "oi").error, /não está mais rodando/);
    assert.match(T.sendSubagentPanelMessage("panel-run", "   ").error, /Mensagem vazia/);
    assert.deepEqual(T.sendSubagentPanelMessage("panel-run", "  olá subagente  "), { ok: true });
    assert.equal(runningEntry.statusState.latestEvent, "interrupt_requested");
    const files = readdirSync(inbox);
    assert.equal(files.length, 1);
    assert.deepEqual(JSON.parse(readFileSync(join(inbox, files[0]), "utf8")), {
      text: "olá subagente",
    });

    assert.equal(T.stopRunningSubagentById("missing"), false);
    assert.equal(T.stopRunningSubagentById("panel-run"), false);
    runningEntry.stopRequested = true;
    assert.equal(T.stopRunningSubagentById("panel-run"), false);
  } finally {
    running().delete("panel-run");
    running().delete("panel-claude");
    rmSync(inbox, { recursive: true, force: true });
    rmSync(join(tmpdir(), "pi-subagents-inbox", "panel-claude-surface"), { recursive: true, force: true });
  }
});

test("widget clicável, /agents e Ctrl+Alt+S abrem o painel", async () => {
  assert.ok(commands.has("agents"));
  assert.ok(shortcuts.has("ctrl+alt+s"));
  const widgetCalls: any[] = [];
  const customCalls: any[] = [];
  const notices: Array<[string, string]> = [];
  const uiCtx: any = {
    cwd: tempDir("panel-ui"),
    hasUI: true,
    sessionManager: { getBranch: () => [] },
    ui: {
      notify: (message: string, level: string) => notices.push([message, level]),
      setWidget: (id: string, factory: any, opts: any) => widgetCalls.push({ id, factory, opts }),
      custom: (factory: any, options: any) =>
        new Promise((resolve) => {
          const component = factory(
            { requestRender() {}, terminal: { rows: 24 } },
            theme,
            {},
            resolve,
          );
          customCalls.push({ component, options, resolve });
        }),
    },
  };
  if (sessionStart) sessionStart({}, uiCtx);
  const a = makeRunning({ id: "w1", name: "alpha", agent: "Explore", sessionFile: join(ROOT, "w1.jsonl") });
  const b = makeRunning({ id: "w2", name: "beta", sessionFile: join(ROOT, "w2.jsonl") });
  running().set(a.id, a);
  running().set(b.id, b);
  try {
    T.updateWidget();
    const entry = widgetCalls.at(-1)!;
    assert.equal(entry.id, "subagent-status");
    assert.equal(entry.opts?.placement, "aboveEditor");
    const widget = entry.factory({}, theme);
    assert.match(widget.render(80).join("\n"), /clique/);
    assert.equal(widget.handleMouse({ type: "click", button: "right", y: 1 }), undefined);
    assert.deepEqual(
      widget.handleMouse({ type: "click", button: "left", y: 2, x: 1, width: 80 }),
      { handled: true },
    );
    await waitForCondition(() => customCalls.length === 1);
    assert.equal(customCalls[0].options.overlay, true);
    const panelText = customCalls[0].component.render(80).join("\n");
    assert.match(panelText, /Subagents/);
    assert.match(panelText, /beta/);
    customCalls[0].component.handleInput("\x1b");
    await new Promise((resolve) => setTimeout(resolve, 0));

    const cmdPromise = commands.get("agents").handler("", uiCtx);
    await waitForCondition(() => customCalls.length === 2);
    customCalls[1].component.handleInput("\x1b");
    await cmdPromise;

    const shortcutPromise = shortcuts.get("ctrl+alt+s").handler(uiCtx);
    await waitForCondition(() => customCalls.length === 3);
    customCalls[2].component.handleInput("\x1b");
    await shortcutPromise;

    running().clear();
    await commands.get("agents").handler("", uiCtx);
    assert.match(notices.at(-1)?.[0] ?? "", /Nenhum subagente rodando/);

    running().set(a.id, a);
    const failNotices: Array<[string, string]> = [];
    const failingCtx: any = {
      hasUI: true,
      ui: {
        notify: (message: string, level: string) => failNotices.push([message, level]),
        custom: async () => {
          throw new Error("boom overlay");
        },
      },
    };
    await T.openSubagentPanel(failingCtx);
    assert.match(failNotices.at(-1)?.[0] ?? "", /Falha ao abrir painel/);
    await T.openSubagentPanel(undefined);
    await T.openSubagentPanel({ hasUI: false, ui: {} });
  } finally {
    for (const call of customCalls) call.resolve?.(undefined);
    running().clear();
    rmSync(uiCtx.cwd, { recursive: true, force: true });
    if (sessionShutdown) sessionShutdown({}, { hasUI: false, ui: {} });
  }
});

test("parar subagente em execução encerra e entrega resultado stopped", async () => {
  setFakePath();
  process.env.FAKE_PI_MODE = "slow";
  const sessionDir = tempDir("slow-sess");
  const { ctx } = makeCtx({
    sessionDir,
    sessionId: "parent-slow",
    sessionFile: join(tempDir("parent-slow"), "p.jsonl"),
  });
  const name = "slow-stop";
  let id: string | undefined;
  let inbox: string | undefined;
  try {
    const started = await execTool("subagent", { agent: "Explore", task: "rodar lento", name }, ctx);
    assert.equal(started.details.status, "started");
    id = started.details.id;
    const runningEntry = T.runningSubagents.get(id);
    assert.ok(runningEntry, "subagente registrado em runningSubagents");
    await waitForCondition(
      () => existsSync(runningEntry.sessionFile) && readFileSync(runningEntry.sessionFile, "utf8").includes("tarefa lenta"),
      3000,
    );

    assert.deepEqual(T.sendSubagentPanelMessage(id, "siga em frente"), { ok: true });
    inbox = join(tmpdir(), "pi-subagents-inbox", runningEntry.surface.replace(/[^A-Za-z0-9._-]/g, "_"));
    assert.equal(readdirSync(inbox).length, 1);

    assert.equal(T.stopRunningSubagentById(id), true);
    const resultMsg = await waitForMessage(
      (entry) => entry.message.customType === "subagent_result" && entry.message.details?.name === name,
      5000,
    );
    assert.equal(resultMsg.message.details.stopped, true);
    assert.equal(resultMsg.message.details.exitCode, 143);
    assert.match(resultMsg.message.content, /stopped by user/);
    assert.match(resultMsg.message.content, /parcial do fake pi/);
    await waitForCondition(() => !T.runningSubagents.has(id!), 2000);
    assert.equal(T.stopRunningSubagentById(id!), false);
  } finally {
    if (id && T.runningSubagents.has(id)) {
      T.stopRunningSubagentById(id);
    }
    if (inbox) rmSync(inbox, { recursive: true, force: true });
  }
});

test("shouldUseNativeSubagents respeita env, UI e tmux disponível", () => {
  const dir = tempDir("fake-tmux-env");
  const fake = join(dir, "tmux");
  writeFileSync(fake, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  try {
    delete process.env.PI_SUBAGENTS_NATIVE;
    delete process.env.TMUX;
    process.env.PI_SUBAGENTS_TMUX_BIN = fake;
    assert.equal(T.shouldUseNativeSubagents({ mode: "tui", hasUI: true }), true);
    assert.equal(T.shouldUseNativeSubagents({ mode: "tui", hasUI: false }), false);
    assert.equal(T.shouldUseNativeSubagents({ mode: "print", hasUI: true }), false);
    assert.equal(T.shouldUseNativeSubagents(undefined), false);

    process.env.PI_SUBAGENTS_NATIVE = "0";
    assert.equal(T.shouldUseNativeSubagents({ mode: "tui", hasUI: true }), false);
    process.env.PI_SUBAGENTS_NATIVE = "1";
    assert.equal(T.shouldUseNativeSubagents({ mode: "print", hasUI: false }), true);
    process.env.PI_SUBAGENTS_TMUX_BIN = join(dir, "missing-tmux");
    assert.equal(T.shouldUseNativeSubagents({ mode: "tui", hasUI: true }), false);

    assert.equal(T.withDoneSentinel("echo Hi"), "echo Hi; __pi_sub_code=$?; echo '__SUBAGENT_DONE_'$__pi_sub_code'__'; exit $__pi_sub_code");
  } finally {
    delete process.env.PI_SUBAGENTS_NATIVE;
    delete process.env.PI_SUBAGENTS_TMUX_BIN;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("openSubagentChat valida backend e delega ao tmux", async () => {
  const dir = tempDir("open-chat-ctrl");
  const fake = join(dir, "tmux");
  const log = join(dir, "tmux.log");
  writeFileSync(
    fake,
    `#!/bin/bash
printf '%s\\n' "$*" >> '${log}'
case " $* " in
  *" list-panes "*) printf '0::%s\\n' ${process.pid}; exit 0;;
  *" -V "*) echo "tmux 3.8"; exit 0;;
esac
exit 0
`,
    { mode: 0o755 },
  );
  running().set(
    "headless-chat",
    makeRunning({ id: "headless-chat", name: "headless", surface: "proc-headless-chat" }),
  );
  running().set(
    "native-chat",
    makeRunning({ id: "native-chat", name: "native", surface: "proc.native-chat", native: true }),
  );
  try {
    assert.match(T.openSubagentChat("missing").error, /não está mais rodando/);
    assert.match(T.openSubagentChat("headless-chat").error, /modo headless/);
    const controller = T.createSubagentPanelController();
    assert.match(controller.openChat("missing").error, /não está mais rodando/);
    assert.equal(T.toPanelItem(running().get("native-chat")).native, true);

    process.env.PI_SUBAGENTS_TMUX_BIN = fake;
    process.env.PI_SUBAGENTS_TMUX_SOCKET = `open-chat-${process.pid}`;
    process.env.TMUX = "/tmp/tmux-1000/default,1,0";

    const widgetCalls: any[] = [];
    const notices: Array<[string, string]> = [];
    const customCalls: any[] = [];
    const uiCtx: any = {
      hasUI: true,
      mode: "tui",
      ui: {
        setWidget: (id: string, factory: any, opts: any) => widgetCalls.push({ id, factory, opts }),
        notify: (message: string, level: string) => notices.push([message, level]),
        custom: (factory: any, options: any) => {
          customCalls.push({ factory, options });
          return Promise.resolve(undefined);
        },
      },
    };
    if (sessionStart) sessionStart({}, uiCtx);
    T.updateWidget();
    const widgetEntry = widgetCalls.at(-1);
    assert.equal(widgetEntry.id, "subagent-status");
    const widget = widgetEntry.factory({}, theme);
    assert.equal(widget.handleMouse({ type: "click", button: "right", y: 2 }), undefined);

    // Clique na linha nativa (2ª linha) abre o chat nativo direto, sem painel.
    assert.deepEqual(widget.handleMouse({ type: "click", button: "left", y: 2 }), { handled: true });
    await waitForCondition(() => existsSync(log) && readFileSync(log, "utf8").includes("display-popup"));
    assert.equal(customCalls.length, 0);

    // Clique na linha headless/borda abre o painel de logs.
    assert.deepEqual(widget.handleMouse({ type: "click", button: "left", y: 1 }), { handled: true });
    await waitForCondition(() => customCalls.length === 1);
    widget.handleMouse({ type: "click", button: "left", y: 0 });
    await waitForCondition(() => customCalls.length === 2);

    const opened = T.openSubagentChat("native-chat");
    assert.equal(opened.ok, true);
    assert.equal(notices.length, 0);
  } finally {
    running().delete("headless-chat");
    running().delete("native-chat");
    delete process.env.PI_SUBAGENTS_TMUX_BIN;
    delete process.env.PI_SUBAGENTS_TMUX_SOCKET;
    delete process.env.TMUX;
    rmSync(dir, { recursive: true, force: true });
  }
});

test(
  "subagente nativo em tmux entrega resultado, para com SIGTERM e limpa sessão",
  { skip: !isTmuxAvailable() },
  async () => {
    setFakePath();
    process.env.PI_SUBAGENTS_NATIVE = "1";
    process.env.PI_SUBAGENTS_TMUX_SOCKET = `native-test-${process.pid}-${Date.now()}`;
    delete process.env.PI_SUBAGENTS_TMUX_BIN;
    try {
      process.env.FAKE_PI_MODE = "native-ok";
      const sessionDir = tempDir("native-sess");
      const { ctx } = makeCtx({
        sessionDir,
        sessionId: "parent-native",
        sessionFile: join(tempDir("parent-native"), "p.jsonl"),
      });
      const nativeCtx = { ...ctx, mode: "tui", hasUI: true };

      const started = await execTool(
        "subagent",
        { agent: "Explore", task: "tarefa nativa", name: "native-ok" },
        nativeCtx,
      );
      assert.equal(started.details.status, "started");
      assert.equal(started.details.native, true);
      const runId = started.details.id;
      const script = readFileSync(started.details.launchScriptFile, "utf8");
      assert.match(script, / pi --session /);
      assert.doesNotMatch(script, /--print/);
      assert.match(script, /PI_SUBAGENT_NATIVE=1/);

      const okMsg = await waitForMessage(
        (entry) =>
          entry.message.customType === "subagent_result" &&
          entry.message.details?.name === "native-ok",
        6000,
      );
      assert.equal(okMsg.message.details.exitCode, 0);
      assert.match(okMsg.message.content, /Nativo ok do fake pi/);
      await waitForCondition(() => !T.runningSubagents.has(runId), 2000);

      // Abort no pane nativo: sidecar aborted vira resultado stopped e remove do widget.
      killTmuxServer();
      process.env.PI_SUBAGENTS_TMUX_SOCKET = `native-test-${process.pid}-${Date.now()}-abort`;
      process.env.FAKE_PI_MODE = "native-abort";
      const abortStart = await execTool(
        "subagent",
        { agent: "Explore", task: "tarefa abortada", name: "native-abort" },
        nativeCtx,
      );
      const abortId = abortStart.details.id;
      const abortMsg = await waitForMessage(
        (entry) =>
          entry.message.customType === "subagent_result" &&
          entry.message.details?.name === "native-abort",
        6000,
      );
      assert.equal(abortMsg.message.details.stopped, true, JSON.stringify(abortMsg.message));
      assert.equal(abortMsg.message.details.exitCode, 143);
      assert.match(abortMsg.message.content, /stopped by user/);
      assert.match(abortMsg.message.content, /parcial abortado/);
      await waitForCondition(() => !T.runningSubagents.has(abortId), 2000);

      killTmuxServer();
      process.env.PI_SUBAGENTS_TMUX_SOCKET = `native-test-${process.pid}-${Date.now()}-slow`;
      process.env.FAKE_PI_MODE = "slow";
      const startedSlow = await execTool(
        "subagent",
        { agent: "Explore", task: "lenta nativa", name: "native-slow" },
        nativeCtx,
      );
      assert.equal(startedSlow.details.native, true);
      const slowId = startedSlow.details.id;
      const slowRun = T.runningSubagents.get(slowId);
      assert.ok(slowRun, "subagente lento registrado");
      assert.equal(slowRun.native, true);
      assert.equal(T.toPanelItem(slowRun).native, true);
      await waitForCondition(
        () =>
          existsSync(slowRun.sessionFile) &&
          readFileSync(slowRun.sessionFile, "utf8").includes("tarefa lenta"),
        3000,
      );
      await waitForCondition(() => tmuxPaneInfo(slowRun.surface).exists, 3000);
      assert.equal(tmuxPaneInfo(slowRun.surface).dead, false);
      assert.equal(T.stopRunningSubagentById(slowId), true);
      const stoppedMsg = await waitForMessage(
        (entry) =>
          entry.message.customType === "subagent_result" &&
          entry.message.details?.name === "native-slow",
        6000,
      );
      assert.equal(stoppedMsg.message.details.stopped, true);
      assert.equal(stoppedMsg.message.details.exitCode, 143);
      await waitForCondition(() => !T.runningSubagents.has(slowId), 2000);
      await waitForCondition(() => !tmuxPaneInfo(slowRun.surface).exists, 2000);
    } finally {
      for (const id of [...T.runningSubagents.keys()]) T.stopRunningSubagentById(id);
      killTmuxServer();
      delete process.env.PI_SUBAGENTS_NATIVE;
      delete process.env.PI_SUBAGENTS_TMUX_SOCKET;
    }
  },
);
