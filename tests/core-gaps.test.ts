import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import piCodeHarness from "../src/index.ts";
import { installBackgroundBash, runBackgroundCommand } from "../src/background-bash.ts";
import { truncateOutputPreview } from "../pi/lib/collapsible-message.ts";
import { ensureToolSearchActive, installDeferredTools } from "../src/deferred.ts";
import { installSkills, resolveSkillContent } from "../src/skills.ts";
import { installCompaction } from "../src/compaction.ts";
import { installFileState } from "../src/file-state.ts";
import { installPlanMode } from "../src/plan-mode.ts";
import {
  createCustomUiHarness,
  createFakePi,
} from "./helpers/extension-harness.ts";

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

test("background-bash tails long output, honors custom ids and reports spawn failures", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-code-bg-edge-"));
  try {
    const long = await runBackgroundCommand(
      `node -e "process.stdout.write('a'.repeat(210000))"`,
      { cwd: dir, timeoutMs: 5000, id: "custom-bg-id" },
    ).done;
    assert.equal(long.id, "custom-bg-id");
    assert.equal(long.status, "completed");
    assert.equal(long.exitCode, 0);
    assert.ok(long.output.length < 8100, `output length ${long.output.length}`);
    assert.match(long.output, /\[\.\.\. \d+ chars omitted \.\.\.\]/);
    assert.ok(long.output.endsWith("a".repeat(8000)));

    const missingShell = await runBackgroundCommand("echo hi", {
      cwd: dir,
      timeoutMs: 1000,
      shell: join(dir, "does-not-exist-shell"),
    }).done;
    assert.equal(missingShell.status, "failed");
    assert.equal(missingShell.exitCode, null);
    assert.match(missingShell.output, /Failed to start command/);

    const failed = await runBackgroundCommand("printf bad; exit 3", { cwd: dir, timeoutMs: 5000 }).done;
    assert.equal(failed.status, "failed");
    assert.equal(failed.exitCode, 3);
    assert.match(failed.output, /bad/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("bash_background notifications cover empty output, failures and missing sendMessage", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-code-bg-notify-"));
  const prevNpmPrefix = process.env.npm_config_prefix;
  delete process.env.npm_config_prefix;
  try {
    const f = createFakePi();
    installBackgroundBash(f.pi);
    const tool = f.tools.get("bash_background");
    let resolveMessage!: (value: any) => void;
    let messagePromise = new Promise<any>((resolve) => {
      resolveMessage = resolve;
    });
    f.pi.sendMessage = (msg: any, options: any) => {
      f.messages.push({ msg, options });
      resolveMessage(msg);
    };

    await tool.execute("1", { command: "true", timeout: 99999 }, undefined, undefined, { cwd: dir });
    const emptyMsg = await withTimeout(messagePromise);
    assert.match(emptyMsg.content, /\(no output\)/);
    assert.match(emptyMsg.content, /<status>completed<\/status>/);
    assert.match(emptyMsg.content, /<exit-code>0<\/exit-code>/);

    messagePromise = new Promise<any>((resolve) => {
      resolveMessage = resolve;
    });
    await tool.execute("2", { command: "exit 7", timeout: -5 }, undefined, undefined, { cwd: dir });
    const failedMsg = await withTimeout(messagePromise);
    assert.match(failedMsg.content, /<status>failed<\/status>/);
    assert.match(failedMsg.content, /<exit-code>7<\/exit-code>/);

    // Without sendMessage the completion callback is a no-op.
    let captured: any;
    const barePi: any = {
      registerTool: (def: any) => {
        captured = def;
      },
    };
    installBackgroundBash(barePi);
    const started = await captured.execute(
      "3",
      { command: "true", timeout: 0 },
      undefined,
      undefined,
      { cwd: dir },
    );
    assert.match(started.content[0].text, /Started background command/);
  } finally {
    if (prevNpmPrefix !== undefined) process.env.npm_config_prefix = prevNpmPrefix;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("bash_background notification renders collapsed and toggles preview on click", () => {
  let renderer: any;
  const pi: any = {
    registerTool: () => {},
    registerMessageRenderer: (type: string, fn: any) => {
      assert.equal(type, "pi-code.bash-background");
      renderer = fn;
    },
  };
  installBackgroundBash(pi);

  const theme = {
    fg: (_color: string, text: string) => String(text),
    bold: (text: string) => String(text),
    bg: (_color: string, text: string) => String(text),
  };
  const lines = Array.from({ length: 20 }, (_, i) => `line-${i + 1}`).join("\n");
  const message = {
    content: `<task-notification>\n<task-id>bg-1</task-id>\n<status>completed</status>\n<exit-code>0</exit-code>\n<command>make test</command>\n<output>\n${lines}\n</output>\n</task-notification>`,
  };
  const comp = renderer(message, { expanded: false, outputPad: 1 }, theme);

  const collapsed = comp.render(80).join("\n");
  assert.match(collapsed, /background/);
  assert.match(collapsed, /completed/);
  assert.match(collapsed, /to expand/);
  assert.doesNotMatch(collapsed, /line-1/);

  const click = { type: "click", button: "left", x: 0, y: 0, width: 80, height: 10 };
  assert.deepEqual(comp.handleMouse(click), { handled: true });
  const expanded = comp.render(80).join("\n");
  assert.match(expanded, /line-1/);
  assert.match(expanded, /line-5/);
  assert.match(expanded, /10 lines omitted/);
  assert.match(expanded, /line-16/);
  assert.match(expanded, /line-20/);
  assert.doesNotMatch(expanded, /line-10/);
  assert.match(expanded, /to collapse/);

  comp.handleMouse(click);
  const collapsedAgain = comp.render(80).join("\n");
  assert.doesNotMatch(collapsedAgain, /line-1/);
  assert.equal(truncateOutputPreview("a\nb"), "a\nb");
});

test("deferred tools handle missing APIs, no-op activation and all harness tools", async () => {
  assert.doesNotThrow(() => ensureToolSearchActive({} as any));

  let active = ["read", "tool_search"];
  const noopPi: any = {
    getAllTools: () => [{ name: "read" }, { name: "tool_search" }],
    getActiveTools: () => [...active],
    setActiveTools: (names: string[]) => {
      active = [...names];
    },
  };
  ensureToolSearchActive(noopPi);
  assert.deepEqual(active, ["read", "tool_search"]);

  let allActive: string[] = ["read"];
  const pi: any = {
    getAllTools: () => [
      { name: "grep" },
      { name: "find" },
      { name: "ls" },
      { name: "tool_search" },
      { name: "codemode" },
    ],
    getActiveTools: () => [...allActive],
    setActiveTools: (names: string[]) => {
      allActive = [...names];
    },
    on: () => {},
  };
  ensureToolSearchActive(pi);
  assert.deepEqual(allActive, ["read", "grep", "find", "ls", "tool_search", "codemode"]);

  const f = createFakePi();
  f.pi.getAllTools = () => [{ name: "tool_search" }, { name: "codemode" }];
  installDeferredTools(f.pi);
  assert.equal(f.handlers.session_start.length, 1);
  assert.equal(f.handlers.before_agent_start.length, 1);
  await f.handlers.session_start[0]({});
  await f.handlers.before_agent_start[0]({});
  assert.ok(f.getActiveTools().includes("tool_search"));
  assert.ok(f.getActiveTools().includes("codemode"));
});

test("skills resolve file content, default base dir, errors and empty skill lists", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-code-skills-gap-"));
  try {
    const filePath = join(dir, "SKILL.md");
    writeFileSync(filePath, "# Skill body");

    const withBase = resolveSkillContent(
      [{ name: "demo", filePath, baseDir: dir }],
      "demo",
    );
    assert.match(withBase, /^Base directory for this skill: /);
    assert.match(withBase, /# Skill body/);
    assert.doesNotMatch(withBase, /Arguments for this skill invocation/);

    const whitespaceArgs = resolveSkillContent(
      [{ name: "demo", filePath }],
      "demo",
      "   ",
    );
    assert.match(whitespaceArgs, new RegExp(dirname(filePath).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.doesNotMatch(whitespaceArgs, /Arguments for this skill invocation/);

    assert.throws(
      () => resolveSkillContent([{ name: "broken" }], "broken"),
      /has no SKILL\.md path/,
    );
    assert.throws(
      () =>
        resolveSkillContent(
          [
            { name: "visible" },
            { name: "hidden", disableModelInvocation: true },
          ],
          "missing",
        ),
      /Unknown skill "missing"\. Available skills: visible$/,
    );
    assert.throws(
      () =>
        resolveSkillContent(
          [{ name: "hidden", disableModelInvocation: true }],
          "missing",
        ),
      /Available skills: \(none\)/,
    );

    const f = createFakePi();
    installSkills(f.pi);
    await f.handlers.before_agent_start[0]({ systemPromptOptions: {} });
    await assert.rejects(
      () => f.tools.get("skill").execute("1", { skill: "none" }),
      /Unknown skill "none"/,
    );

    await f.handlers.before_agent_start[0]({
      systemPromptOptions: {
        skills: [{ name: "demo", filePath, baseDir: dir }],
      },
    });
    const result = await f.tools.get("skill").execute("2", {
      skill: "demo",
      args: "do it",
    });
    assert.match(result.content[0].text, /# Skill body/);
    assert.match(result.content[0].text, /Arguments for this skill invocation:\ndo it/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("compaction hook registration delegates to core with graceful fallbacks", async () => {
  const f = createFakePi();
  installCompaction(f.pi);
  assert.equal(f.handlers.session_before_compact.length, 1);
  const handler = f.handlers.session_before_compact[0];

  const noPreparation = await handler({ signal: new AbortController().signal }, {});
  assert.equal(noPreparation, undefined);

  const noModel = await handler(
    {
      signal: new AbortController().signal,
      preparation: { messagesToSummarize: [], turnPrefixMessages: [] },
    },
    {},
  );
  assert.equal(noModel, undefined);

  const event = {
    signal: new AbortController().signal,
    preparation: {
      messagesToSummarize: [
        { role: "user", content: [{ type: "text", text: "hello" }], timestamp: Date.now() },
      ],
      turnPrefixMessages: [],
      firstKeptEntryId: "entry-1",
      tokensBefore: 321,
    },
  };
  const failing = await handler(event, {
    model: { provider: "p", id: "m" },
    modelRegistry: {
      complete: async () => {
        throw new Error("boom");
      },
    },
  });
  assert.equal(failing, undefined);

  const ok = await handler(event, {
    model: { provider: "p", id: "m" },
    modelRegistry: {
      complete: async () => ({
        content: [{ type: "text", text: "summary text" }],
        usage: { input: 3, output: 4 },
      }),
    },
  });
  assert.equal(ok.compaction.summary, "summary text");
  assert.equal(ok.compaction.firstKeptEntryId, "entry-1");
  assert.equal(ok.compaction.tokensBefore, 321);
  assert.deepEqual(ok.compaction.usage, { input: 3, output: 4 });
});

test("index registers the full harness and adapts before_agent_start prompts", async () => {
  const f = createFakePi();
  piCodeHarness(f.pi);
  for (const tool of [
    "bash_background",
    "task_create",
    "task_update",
    "task_get",
    "task_list",
    "skill",
    "enter_plan_mode",
    "exit_plan_mode",
    "ask_question",
  ]) {
    assert.ok(f.tools.has(tool) || tool === "ask_question", `missing tool ${tool}`);
  }
  assert.ok(f.commands.has("tasks"));
  assert.ok(f.commands.has("plan"));
  assert.ok(f.handlers.session_before_compact);
  assert.ok(f.handlers.before_agent_start.length > 0);

  const event: any = {
    systemPromptOptions: {
      selectedTools: ["read"],
      hiddenTools: [],
      toolSnippets: { read: "Read a file" },
      promptGuidelines: ["Keep it short."],
      sections: {},
    },
  };
  const handler = f.handlers.before_agent_start.at(-1)!;
  await handler(event);
  assert.match(event.systemPromptOptions.customPrompt, /# System/);
  assert.match(event.systemPromptOptions.customPrompt, /- read: Read a file/);
  assert.match(event.systemPromptOptions.customPrompt, /Keep it short\./);
});

test("installFileState covers restore/tree, missing paths, error results and write checks", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-code-fs-gap-"));
  try {
    const aPath = join(dir, "a.txt");
    const bPath = join(dir, "b.txt");
    writeFileSync(aPath, "hello");
    writeFileSync(bPath, "v1");
    const hashA = createHash("sha256").update("hello").digest("hex");

    const f = createFakePi();
    installFileState(f.pi);
    const branch: any[] = [
      { type: "message" },
      { type: "custom", customType: "other", data: { files: {} } },
      { type: "custom", customType: "pi-code.file-state", data: { files: { [aPath]: { hash: "bad" } } } },
      { type: "custom", customType: "pi-code.file-state", data: { files: { [aPath]: { hash: hashA } } } },
    ];
    const ctx: any = {
      cwd: dir,
      sessionManager: { getBranch: () => branch },
    };
    await f.handlers.session_start[0]({}, ctx);
    assert.equal(f.entries.length, 0);
    assert.equal(
      await f.handlers.tool_call[0]({ toolName: "edit", input: { path: "a.txt" } }, ctx),
      undefined,
    );

    // Missing path inputs are ignored for both edit and write.
    assert.equal(
      await f.handlers.tool_call[0]({ toolName: "edit", input: {} }, ctx),
      undefined,
    );
    assert.equal(
      await f.handlers.tool_call[0]({ toolName: "write", input: { path: "" } }, ctx),
      undefined,
    );

    // Error results and unrelated tools do not record state.
    assert.equal(
      await f.handlers.tool_result[0](
        { toolName: "read", input: { path: "a.txt" }, isError: true },
        ctx,
      ),
      undefined,
    );
    assert.equal(f.entries.length, 0);
    assert.equal(
      await f.handlers.tool_result[0](
        { toolName: "read", input: {}, isError: false },
        ctx,
      ),
      undefined,
    );
    assert.equal(
      await f.handlers.tool_result[0](
        { toolName: "bash", input: { path: "a.txt" }, isError: false },
        ctx,
      ),
      undefined,
    );

    const writeBlocked = await f.handlers.tool_call[0](
      { toolName: "write", input: { path: "b.txt" } },
      ctx,
    );
    assert.equal(writeBlocked.block, true);
    assert.match(writeBlocked.reason, /has not been read/);

    await f.handlers.tool_result[0](
      { toolName: "read", input: { path: "@b.txt" }, isError: false },
      ctx,
    );
    assert.equal(f.entries.length, 1);
    assert.equal(
      await f.handlers.tool_call[0](
        { toolName: "write", input: { path: "b.txt" } },
        ctx,
      ),
      undefined,
    );

    await f.handlers.tool_result[0](
      { toolName: "write", input: { path: "b.txt" }, isError: false },
      ctx,
    );
    assert.equal(f.entries.length, 2);

    writeFileSync(bPath, "v2");
    const stale = await f.handlers.tool_call[0](
      { toolName: "write", input: { path: "b.txt" } },
      ctx,
    );
    assert.equal(stale.block, true);
    assert.match(stale.reason, /modified since it was last read/);

    // session_tree restores from its own branch and can clear prior state.
    const treeCtx: any = {
      cwd: dir,
      sessionManager: { getBranch: () => [] },
    };
    await f.handlers.session_tree[0]({}, treeCtx);
    const cleared = await f.handlers.tool_call[0](
      { toolName: "edit", input: { path: "a.txt" } },
      treeCtx,
    );
    assert.equal(cleared.block, true);
    assert.match(cleared.reason, /has not been read/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("plan mode covers disabled exit, empty plan, declined approval and restored draft prompt", async () => {
  const f = createFakePi();
  installPlanMode(f.pi);
  const h = createCustomUiHarness();
  const toolCall = f.handlers.tool_call[0];

  const notEnabled = await f.tools
    .get("exit_plan_mode")
    .execute("0", { plan: "1. X" }, undefined, undefined, h.ctx);
  assert.equal(notEnabled.details.approved, false);
  assert.match(notEnabled.content[0].text, /not in plan mode/);

  const disabledEvent: any = {
    systemPromptOptions: { sections: { plan_mode: "stale" } },
  };
  await f.handlers.before_agent_start[0](disabledEvent);
  assert.equal("plan_mode" in disabledEvent.systemPromptOptions.sections, false);

  assert.equal(
    await toolCall({ toolName: "edit", input: { path: "a" } }, h.ctx),
    undefined,
  );

  const entered = await f.tools
    .get("enter_plan_mode")
    .execute("1", {}, undefined, undefined, h.ctx);
  assert.equal(entered.details.enabled, true);
  const noticesAfterEnter = h.notices.length;
  await f.tools.get("enter_plan_mode").execute("1b", {}, undefined, undefined, h.ctx);
  assert.equal(h.notices.length, noticesAfterEnter, "already-enabled enter is a no-op");

  await assert.rejects(
    () => f.tools.get("exit_plan_mode").execute("2", { plan: "   " }, undefined, undefined, h.ctx),
    /plan must not be empty/,
  );

  h.ui.confirm = async () => false;
  const declined = await f.tools
    .get("exit_plan_mode")
    .execute("3", { plan: "1. Draft plan" }, undefined, undefined, h.ctx);
  assert.equal(declined.details.approved, false);
  assert.match(declined.content[0].text, /declined the plan/);
  assert.ok(!f.getActiveTools().includes("edit"));
  assert.ok(!f.getActiveTools().includes("write"));

  const draftEvent: any = { systemPromptOptions: { sections: {} } };
  await f.handlers.before_agent_start[0](draftEvent);
  assert.match(draftEvent.systemPromptOptions.sections.plan_mode, /Current draft plan/);
  assert.match(draftEvent.systemPromptOptions.sections.plan_mode, /1\. Draft plan/);

  assert.equal(
    await toolCall({ toolName: "read", input: { path: "a" } }, h.ctx),
    undefined,
  );

  h.ui.confirm = async () => true;
  const approved = await f.tools
    .get("exit_plan_mode")
    .execute("4", { plan: "1. Draft plan" }, undefined, undefined, h.ctx);
  assert.equal(approved.details.approved, true);
  assert.ok(f.getActiveTools().includes("edit"));
  assert.ok(f.getActiveTools().includes("write"));
});

test("plan command handler toggles state and covers already-enabled/disabled notifications", async () => {
  const f = createFakePi();
  installPlanMode(f.pi);
  const h = createCustomUiHarness();
  const handler = f.commands.get("plan").handler;

  await handler("", h.ctx);
  assert.match(h.notices.at(-1)![0], /Plan mode enabled/);
  assert.ok(!f.getActiveTools().includes("edit"));

  await handler("on", h.ctx);
  assert.match(h.notices.at(-1)![0], /already enabled/);

  await handler("off", h.ctx);
  assert.match(h.notices.at(-1)![0], /Plan mode disabled/);
  assert.ok(f.getActiveTools().includes("edit"));
  assert.ok(f.getActiveTools().includes("write"));

  await handler("off", h.ctx);
  assert.match(h.notices.at(-1)![0], /already disabled/);

  await handler("on", h.ctx);
  assert.match(h.notices.at(-1)![0], /Plan mode enabled/);
});

test("plan mode restore handles enabled draft branches and adds edit/write when restoring", async () => {
  const f = createFakePi(["read", "bash"]);
  installPlanMode(f.pi);
  const ctx: any = {
    hasUI: true,
    cwd: process.cwd(),
    ui: { notify: () => {}, setStatus: () => {}, confirm: async () => true },
    sessionManager: {
      getBranch: () => [
        {
          type: "custom",
          customType: "pi-code.plan-mode",
          data: {
            enabled: true,
            plan: "1. Restored draft",
            toolsBefore: ["read", "bash", "edit"],
          },
        },
      ],
    },
  };
  await f.handlers.session_tree[0]({}, ctx);
  assert.deepEqual(f.getActiveTools(), ["read", "bash"]);

  const event: any = { systemPromptOptions: { sections: {} } };
  await f.handlers.before_agent_start[0](event);
  assert.match(event.systemPromptOptions.sections.plan_mode, /1\. Restored draft/);

  // Disabled restore without toolsBefore adds edit/write back even if absent.
  const disabledCtx: any = {
    sessionManager: { getBranch: () => [] },
  };
  await f.handlers.session_tree[0]({}, disabledCtx);
  assert.deepEqual(f.getActiveTools(), ["read", "bash", "edit", "write"]);
});
