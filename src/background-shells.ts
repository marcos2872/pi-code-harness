import { replaceControlCharacters, stripTerminalSequences } from "@earendil-works/pi-tui";

export type BackgroundShellStatus = "running" | "completed" | "failed" | "timed_out" | "stopped";
export type BackgroundShellFinalStatus = Exclude<BackgroundShellStatus, "running">;

export const MAX_BACKGROUND_SHELL_OUTPUT = 200_000;
export const MAX_BACKGROUND_SHELL_HISTORY = 20;

export interface BackgroundShellEntry {
  id: string;
  command: string;
  description?: string;
  cwd: string;
  startedAt: number;
  finishedAt?: number;
  status: BackgroundShellStatus;
  exitCode: number | null;
  output: string;
  outputVersion: number;
  stopRequested: boolean;
}

export interface BackgroundShellStartInput {
  id: string;
  command: string;
  description?: string;
  cwd: string;
  startedAt?: number;
}

export interface BackgroundShellFinishInput {
  status: BackgroundShellFinalStatus;
  exitCode: number | null;
}

export class BackgroundShellStore {
  private entries: BackgroundShellEntry[] = [];
  private stoppers = new Map<string, () => boolean>();
  private listeners = new Set<() => void>();
  private _version = 0;

  /** Incrementa a cada mudança, inclusive saída; o painel usa para saber quando redesenhar. */
  get version(): number {
    return this._version;
  }

  start(input: BackgroundShellStartInput, stop?: () => boolean): BackgroundShellEntry {
    if (this.get(input.id)) {
      throw new Error(`Background shell ${input.id} already exists`);
    }
    const entry: BackgroundShellEntry = {
      id: input.id,
      command: input.command,
      ...(input.description ? { description: input.description } : {}),
      cwd: input.cwd,
      startedAt: input.startedAt ?? Date.now(),
      status: "running",
      exitCode: null,
      output: "",
      outputVersion: 0,
      stopRequested: false,
    };
    this.entries.push(entry);
    if (stop) this.stoppers.set(entry.id, stop);
    this.notify();
    return entry;
  }

  setStop(id: string, stop: () => boolean): void {
    if (this.get(id)?.status === "running") this.stoppers.set(id, stop);
  }

  appendOutput(id: string, chunk: string): void {
    const entry = this.get(id);
    if (!entry || entry.status !== "running" || chunk.length === 0) return;
    entry.output += chunk;
    if (entry.output.length > MAX_BACKGROUND_SHELL_OUTPUT) {
      entry.output = entry.output.slice(-MAX_BACKGROUND_SHELL_OUTPUT);
    }
    entry.outputVersion += 1;
    this._version += 1;
  }

  finish(id: string, input: BackgroundShellFinishInput): void {
    const entry = this.get(id);
    if (!entry || entry.status !== "running") return;
    entry.status = input.status;
    entry.exitCode = input.exitCode;
    entry.finishedAt = Date.now();
    entry.stopRequested = false;
    this.stoppers.delete(id);
    this.pruneHistory();
    this.notify();
  }

  stop(id: string): boolean {
    const entry = this.get(id);
    if (!entry || entry.status !== "running" || entry.stopRequested) return false;
    const stopper = this.stoppers.get(id);
    if (!stopper || !stopper()) return false;
    entry.stopRequested = true;
    this.notify();
    return true;
  }

  get(id: string): BackgroundShellEntry | undefined {
    return this.entries.find((entry) => entry.id === id);
  }

  list(): readonly BackgroundShellEntry[] {
    return this.entries;
  }

  runningCount(): number {
    return this.entries.filter((entry) => entry.status === "running").length;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private pruneHistory(): void {
    const finished = this.entries.filter((entry) => entry.status !== "running");
    const excess = finished.length - MAX_BACKGROUND_SHELL_HISTORY;
    if (excess <= 0) return;
    const removed = new Set(finished.slice(0, excess).map((entry) => entry.id));
    this.entries = this.entries.filter((entry) => !removed.has(entry.id));
    for (const id of removed) this.stoppers.delete(id);
  }

  private notify(): void {
    this._version += 1;
    for (const listener of [...this.listeners]) listener();
  }
}

const GLOBAL_STORE_KEY = Symbol.for("pi-code/background-shells");

/** Store compartilhado entre recargas de extensão (/reload) no mesmo processo. */
export function getBackgroundShellStore(): BackgroundShellStore {
  const global = globalThis as any;
  const existing = global[GLOBAL_STORE_KEY];
  if (existing && typeof existing.list === "function" && typeof existing.runningCount === "function") {
    return existing;
  }
  const store = new BackgroundShellStore();
  global[GLOBAL_STORE_KEY] = store;
  return store;
}

export function formatShellDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (totalMinutes < 60) return `${totalMinutes}m ${seconds}s`;
  const hours = Math.floor(totalMinutes / 60);
  return `${hours}h ${totalMinutes % 60}m`;
}

export function firstCommandLine(command: string): string {
  return command.split(/\r?\n/).find((line) => line.trim().length > 0)?.trim() ?? "";
}

export function formatShellLabel(entry: Pick<BackgroundShellEntry, "command" | "description">): string {
  const command = firstCommandLine(entry.command) || "(comando)";
  const description = entry.description?.trim();
  return description ? `${description} — ${command}` : command;
}

export function formatShellStatus(
  entry: Pick<BackgroundShellEntry, "status" | "stopRequested" | "exitCode">,
): string {
  switch (entry.status) {
    case "running":
      return entry.stopRequested ? "parando…" : "rodando";
    case "completed":
      return "concluído";
    case "failed":
      return entry.exitCode == null ? "falhou" : `falhou · exit ${entry.exitCode}`;
    case "timed_out":
      return "timeout";
    case "stopped":
      return "parado";
  }
}

export function sanitizeShellOutput(output: string): string[] {
  if (!output) return [];
  const text = stripTerminalSequences(output).replace(/\r\n/g, "\n");
  const lines = text.split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines.map((line) => {
    const segments = line.split("\r");
    return replaceControlCharacters(segments[segments.length - 1] ?? "");
  });
}
