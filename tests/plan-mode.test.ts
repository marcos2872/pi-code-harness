import test from "node:test";
import assert from "node:assert/strict";
import { isSafePlanCommand } from "../src/plan-mode-core.ts";
import { installPlanMode } from "../src/plan-mode.ts";

test("isSafePlanCommand allows read-only commands and blocks writes/chains", () => {
  for (const cmd of ["ls -la", "git status", "git log -5 --oneline", "cat a.txt", "grep -r foo src", "rg foo", "find . -name '*.ts'", "git branch", "npm list", "sed -n '1,10p' a.txt"]) {
    assert.equal(isSafePlanCommand(cmd), true, cmd);
  }
  for (const cmd of ["rm -rf x", "git commit -m x", "npm install", "echo hi > a.txt", "ls && rm x", "find . -delete", "sed -i s/a/b/ f", "git checkout -- a", "node -e '1'", "cat \"$(pwd)\""]) {
    assert.equal(isSafePlanCommand(cmd), false, cmd);
  }
});

function fakePi(initialTools: string[] = ["read", "bash", "edit", "write", "grep"]) {
  const handlers: Record<string, Function[]> = {};
  const tools = new Map<string, any>();
  const commands = new Map<string, any>();
  const entries: any[] = [];
  let activeTools = [...initialTools];
  let flags: Record<string, unknown> = {};
  const pi: any = {
    on: (name: string, fn: Function) => {
      (handlers[name] ??= []).push(fn);
      return () => {};
    },
    registerTool: (def: any) => tools.set(def.name, def),
    registerCommand: (name: string, def: any) => commands.set(name, def),
    registerFlag: () => {},
    getFlag: (name: string) => flags[name] ?? false,
    getActiveTools: () => [...activeTools],
    setActiveTools: (names: string[]) => { activeTools = [...names]; },
    appendEntry: (customType: string, data: any) => entries.push({ type: "custom", customType, data }),
  };
  return { pi, handlers, tools, commands, entries, getActive: () => activeTools, setFlags: (f: Record<string, unknown>) => { flags = f; } };
}

function ctx(hasUI: boolean, confirmValue = true) {
  return {
    cwd: "/tmp",
    hasUI,
    ui: {
      confirm: async () => confirmValue,
      notify: () => {},
      setStatus: () => {},
    },
    sessionManager: { getBranch: () => [] },
  } as any;
}

test("plan mode blocks edits/writes and unsafe bash, restores tools on approval", async () => {
  const f = fakePi();
  installPlanMode(f.pi);
  const c = ctx(true, true);
  await f.handlers.session_start[0]({}, c);

  const enter = await f.tools.get("enter_plan_mode").execute("1", {}, undefined, undefined, c);
  assert.match(enter.content[0].text, /Plan mode enabled/);
  assert.deepEqual(f.getActive(), ["read", "bash", "grep"]);

  const editBlocked = await f.handlers.tool_call[0]({ toolName: "edit", input: { path: "a" } }, c);
  assert.equal(editBlocked.block, true);
  const writeBlocked = await f.handlers.tool_call[0]({ toolName: "write", input: { path: "a" } }, c);
  assert.equal(writeBlocked.block, true);
  const unsafe = await f.handlers.tool_call[0]({ toolName: "bash", input: { command: "rm -rf x" } }, c);
  assert.equal(unsafe.block, true);
  const safe = await f.handlers.tool_call[0]({ toolName: "bash", input: { command: "git status" } }, c);
  assert.equal(safe, undefined);

  const planEvent: any = { systemPromptOptions: { sections: {} } };
  await f.handlers.before_agent_start[0](planEvent);
  assert.match(planEvent.systemPromptOptions.sections.plan_mode, /Plan mode is active/);

  const exited = await f.tools.get("exit_plan_mode").execute("2", { plan: "1. Do X" }, undefined, undefined, c);
  assert.match(exited.content[0].text, /approved/i);
  assert.deepEqual(new Set(f.getActive()), new Set(["read", "bash", "edit", "write", "grep"]));
  assert.ok(!("plan_mode" in planEvent.systemPromptOptions.sections) || planEvent.systemPromptOptions.sections.plan_mode !== undefined);
});

test("plan mode denies exit without UI unless auto-approve flag is set", async () => {
  const f = fakePi();
  installPlanMode(f.pi);
  const c = ctx(false);
  await f.handlers.session_start[0]({}, c);
  await f.tools.get("enter_plan_mode").execute("1", {}, undefined, undefined, c);
  const denied = await f.tools.get("exit_plan_mode").execute("2", { plan: "1. X" }, undefined, undefined, c);
  assert.match(denied.content[0].text, /requires an interactive UI/);
  assert.deepEqual(f.getActive(), ["read", "bash", "grep"]);

  f.setFlags({ "claude-plan-auto-approve": true });
  const approved = await f.tools.get("exit_plan_mode").execute("3", { plan: "1. X" }, undefined, undefined, c);
  assert.match(approved.content[0].text, /approved/i);
  assert.ok(f.getActive().includes("edit"));
});
