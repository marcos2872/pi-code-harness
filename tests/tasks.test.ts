import test from "node:test";
import assert from "node:assert/strict";
import { TaskStore, formatTask } from "../src/tasks-core.ts";
import { installTasks } from "../src/tasks.ts";

function fakePi() {
  const handlers: Record<string, Function[]> = {};
  const tools = new Map<string, any>();
  const commands = new Map<string, any>();
  const entries: any[] = [];
  const pi: any = {
    on: (name: string, fn: Function) => {
      (handlers[name] ??= []).push(fn);
      return () => {};
    },
    registerTool: (def: any) => tools.set(def.name, def),
    registerCommand: (name: string, def: any) => commands.set(name, def),
    appendEntry: (customType: string, data: any) => entries.push({ type: "custom", customType, data }),
  };
  return { pi, handlers, tools, commands, entries };
}

test("TaskStore creates, updates, lists and restores tasks", () => {
  const store = new TaskStore();
  const t1 = store.create({ subject: "First", description: "d" });
  assert.equal(t1.id, 1);
  assert.equal(t1.status, "pending");
  store.update(t1.id, { status: "in_progress" });
  const t2 = store.create({ subject: "Second" });
  assert.equal(t2.id, 2);
  assert.match(formatTask(store.get(1)!), /#1 \[in_progress\] First/);
  const snap = store.snapshot();
  const restored = new TaskStore();
  restored.restore(snap);
  assert.deepEqual(restored.list(), store.list());
  assert.equal(restored.create({ subject: "Third" }).id, 3);
  assert.throws(() => store.create({ subject: "  " }), /must not be empty/);
  assert.throws(() => store.update(1, { status: "bogus" as any }), /invalid status/);
});

test("installTasks registers tools, blocks nothing and persists state", async () => {
  const { pi, handlers, tools, commands, entries } = fakePi();
  installTasks(pi);
  for (const name of ["task_create", "task_update", "task_get", "task_list"]) {
    assert.equal(tools.get(name).exposure, "codemode");
    assert.ok(tools.get(name).outputSchema);
  }

  const ctx: any = { cwd: "/tmp", sessionManager: { getBranch: () => [] } };
  await handlers.session_start[0]({}, ctx);
  const created = await tools.get("task_create").execute("1", { subject: "Do thing" });
  assert.match(created.content[0].text, /Created task #1: Do thing/);
  assert.equal(created.structuredContent.task.id, 1);
  await tools.get("task_update").execute("2", { id: 1, status: "completed" });
  const listed = await tools.get("task_list").execute("3", {});
  assert.match(listed.content[0].text, /#1 \[completed\] Do thing/);
  assert.equal(listed.structuredContent.tasks[0].status, "completed");
  assert.equal(entries.length, 2);

  const restoredFake = fakePi();
  installTasks(restoredFake.pi);
  const restoreCtx: any = {
    cwd: "/tmp",
    sessionManager: { getBranch: () => restoredFake.entries.concat(entries) },
  };
  await restoredFake.handlers.session_start[0]({}, restoreCtx);
  const got = await restoredFake.tools.get("task_get").execute("4", { id: 1 });
  assert.match(got.content[0].text, /Do thing/);
  await commands.get("tasks").handler("", { ui: { notify: () => {} } });
});
