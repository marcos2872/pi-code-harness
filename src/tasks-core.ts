export type TaskStatus = "pending" | "in_progress" | "completed" | "cancelled";

export const TASK_STATUSES: TaskStatus[] = ["pending", "in_progress", "completed", "cancelled"];

export interface TaskItem {
  id: number;
  subject: string;
  description: string;
  status: TaskStatus;
  activeForm?: string;
}

export interface TaskSnapshot {
  nextId: number;
  tasks: TaskItem[];
}

export class TaskStore {
  private nextId = 1;
  private tasks: TaskItem[] = [];

  create(input: { subject: string; description?: string; activeForm?: string }): TaskItem {
    const subject = input.subject.trim();
    if (!subject) throw new Error("subject must not be empty");
    const task: TaskItem = {
      id: this.nextId++,
      subject,
      description: input.description?.trim() ?? "",
      status: "pending",
      ...(input.activeForm ? { activeForm: input.activeForm.trim() } : {}),
    };
    this.tasks.push(task);
    return task;
  }

  update(
    id: number,
    changes: { status?: TaskStatus; subject?: string; description?: string; activeForm?: string },
  ): TaskItem | null {
    const task = this.tasks.find((t) => t.id === id);
    if (!task) return null;
    if (changes.status !== undefined) {
      if (!TASK_STATUSES.includes(changes.status)) throw new Error(`invalid status: ${changes.status}`);
      task.status = changes.status;
    }
    if (changes.subject !== undefined) {
      if (!changes.subject.trim()) throw new Error("subject must not be empty");
      task.subject = changes.subject.trim();
    }
    if (changes.description !== undefined) task.description = changes.description;
    if (changes.activeForm !== undefined) task.activeForm = changes.activeForm;
    return task;
  }

  get(id: number): TaskItem | null {
    return this.tasks.find((t) => t.id === id) ?? null;
  }

  list(): TaskItem[] {
    return [...this.tasks];
  }

  snapshot(): TaskSnapshot {
    return { nextId: this.nextId, tasks: this.tasks.map((t) => ({ ...t })) };
  }

  restore(snapshot: TaskSnapshot | undefined): void {
    if (!snapshot || !Array.isArray(snapshot.tasks)) {
      this.nextId = 1;
      this.tasks = [];
      return;
    }
    this.nextId = Number(snapshot.nextId) || snapshot.tasks.length + 1;
    this.tasks = snapshot.tasks
      .filter((t) => t && typeof t.id === "number" && typeof t.subject === "string")
      .map((t) => ({
        id: t.id,
        subject: t.subject,
        description: typeof t.description === "string" ? t.description : "",
        status: TASK_STATUSES.includes(t.status) ? t.status : "pending",
        ...(t.activeForm ? { activeForm: t.activeForm } : {}),
      }));
  }
}

export function formatTask(task: TaskItem): string {
  const description = task.description ? `\n  ${task.description}` : "";
  return `#${task.id} [${task.status}] ${task.subject}${description}`;
}
