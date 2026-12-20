import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { TaskStore, TASK_STATUSES, formatTask } from "./tasks-core.ts";

const TASKS_ENTRY = "pi-code.tasks";

const TaskCreateParams = Type.Object({
  subject: Type.String({ description: "Short imperative title for the task" }),
  description: Type.Optional(Type.String({ description: "Detailed description of what needs to be done" })),
  activeForm: Type.Optional(Type.String({ description: "Present-continuous label shown while in progress" })),
});

const TaskUpdateParams = Type.Object({
  id: Type.Number({ description: "Task id" }),
  status: Type.Optional(
    Type.Union(TASK_STATUSES.map((s) => Type.Literal(s)) as any, { description: "New status" }),
  ),
  subject: Type.Optional(Type.String({ description: "New subject" })),
  description: Type.Optional(Type.String({ description: "New description" })),
  activeForm: Type.Optional(Type.String({ description: "New activeForm label" })),
});

const TaskGetParams = Type.Object({
  id: Type.Number({ description: "Task id" }),
});

const TaskListParams = Type.Object({});

const TaskSchema = Type.Object({
  id: Type.Number(),
  subject: Type.String(),
  description: Type.String(),
  status: Type.Union(TASK_STATUSES.map((s) => Type.Literal(s)) as any),
  activeForm: Type.Optional(Type.String()),
});
const TaskResultSchema = Type.Object({ task: TaskSchema });
const TaskListResultSchema = Type.Object({ tasks: Type.Array(TaskSchema) });

function text(content: string, structuredContent: unknown) {
  return { content: [{ type: "text" as const, text: content }], details: structuredContent, structuredContent };
}

export function installTasks(pi: ExtensionAPI): void {
  const store = new TaskStore();

  const persist = () => pi.appendEntry(TASKS_ENTRY, store.snapshot());

  const restore = (ctx: ExtensionContext) => {
    let latest: any;
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type === "custom" && (entry as any).customType === TASKS_ENTRY) {
        latest = (entry as any).data;
      }
    }
    store.restore(latest);
  };

  pi.on("session_start", (_event, ctx) => restore(ctx));
  pi.on("session_tree", (_event, ctx) => restore(ctx));

  pi.registerTool({
    name: "task_create",
    label: "Task Create",
    description:
      "Create a new task in the session task list. Use for multi-step work planning; returns the task id.",
    parameters: TaskCreateParams,
    outputSchema: TaskResultSchema,
    exposure: "codemode",
    async execute(_id, params) {
      const task = store.create(params);
      persist();
      return text(`Created task #${task.id}: ${task.subject}`, { task });
    },
  });

  pi.registerTool({
    name: "task_update",
    label: "Task Update",
    description:
      "Update a task's status (pending, in_progress, completed, cancelled) or text fields. Mark tasks completed as soon as they are done.",
    parameters: TaskUpdateParams,
    outputSchema: TaskResultSchema,
    exposure: "codemode",
    async execute(_id, params) {
      const { id, ...changes } = params as any;
      const task = store.update(id, changes);
      if (!task) throw new Error(`Task #${id} not found`);
      persist();
      return text(`Updated task #${task.id} [${task.status}]: ${task.subject}`, { task });
    },
  });

  pi.registerTool({
    name: "task_get",
    label: "Task Get",
    description: "Read one task by id.",
    parameters: TaskGetParams,
    outputSchema: TaskResultSchema,
    exposure: "codemode",
    async execute(_id, params) {
      const task = store.get(params.id);
      if (!task) throw new Error(`Task #${params.id} not found`);
      return text(formatTask(task), { task });
    },
  });

  pi.registerTool({
    name: "task_list",
    label: "Task List",
    description: "List all tasks in the session task list with their ids and statuses.",
    parameters: TaskListParams,
    outputSchema: TaskListResultSchema,
    exposure: "codemode",
    async execute() {
      const tasks = store.list();
      const body = tasks.length === 0 ? "No tasks." : tasks.map(formatTask).join("\n");
      return text(body, { tasks });
    },
  });

  pi.registerCommand("tasks", {
    description: "Show the session task list",
    handler: async (_args, ctx) => {
      const tasks = store.list();
      const body =
        tasks.length === 0
          ? "No tasks yet."
          : tasks.map((t) => `${t.status === "completed" ? "✓" : "○"} ${formatTask(t)}`).join("\n");
      ctx.ui.notify(body, "info");
    },
  });
}
