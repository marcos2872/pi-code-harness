import { spawn, spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";

export const TMUX_STOP_GRACE_MS = 2_000;

const TMUX_CONFIG_BODY = [
  "set -g remain-on-exit on",
  "set -g status off",
  "set -g history-limit 10000",
  "set -g window-size latest",
  "set -g escape-time 10",
  "set -g extended-keys on",
  "set -g extended-keys-format csi-u",
  "",
].join("\n");

export interface TmuxRunResult {
  ok: boolean;
  status: number | null;
  stdout: string;
  stderr: string;
  error?: string;
}

export interface TmuxPaneInfo {
  exists: boolean;
  dead: boolean;
  exitCode: number | null;
  pid: number | null;
}

export type OpenChatPlan =
  | { kind: "popup"; argv: string[]; command: string }
  | { kind: "terminal"; argv: string[]; command: string; scriptPath: string }
  | { kind: "manual"; command: string; error: string };

export function tmuxBin(env: NodeJS.ProcessEnv = process.env): string {
  return env.PI_SUBAGENTS_TMUX_BIN?.trim() || "tmux";
}

export function tmuxSocket(env: NodeJS.ProcessEnv = process.env): string {
  return env.PI_SUBAGENTS_TMUX_SOCKET?.trim() || `pi-code-subagents-${process.pid}`;
}

/** Nome de sessão tmux: tmux não aceita `.` nem `:` no nome. */
export function tmuxSessionName(id: string): string {
  const clean = id.replace(/[^A-Za-z0-9_-]/g, "_");
  return clean || "subagent";
}

export function tmuxConfigPath(): string {
  const dir = join(tmpdir(), "pi-code-subagents");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `tmux-${process.pid}.conf`);
  if (!existsSync(path)) writeFileSync(path, TMUX_CONFIG_BODY, "utf8");
  return path;
}

export function isTmuxAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    const result = spawnSync(tmuxBin(env), ["-V"], {
      encoding: "utf8",
      timeout: 2_000,
      env,
    });
    return result.status === 0;
  } catch {
    return false;
  }
}

export function runTmux(
  args: string[],
  options?: { env?: NodeJS.ProcessEnv; timeoutMs?: number },
): TmuxRunResult {
  const env = options?.env ?? process.env;
  try {
    const result = spawnSync(
      tmuxBin(env),
      ["-L", tmuxSocket(env), "-f", tmuxConfigPath(), ...args],
      {
        encoding: "utf8",
        timeout: options?.timeoutMs ?? 5_000,
        env,
      },
    );
    if (result.error) {
      return {
        ok: false,
        status: null,
        stdout: result.stdout ?? "",
        stderr: result.stderr ?? "",
        error: result.error.message,
      };
    }
    return {
      ok: result.status === 0,
      status: result.status ?? null,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
    };
  } catch (error) {
    return {
      ok: false,
      status: null,
      stdout: "",
      stderr: "",
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function startTmuxSession(
  id: string,
  command: string,
  options?: { width?: number; height?: number; cwd?: string; env?: NodeJS.ProcessEnv },
): TmuxRunResult {
  const args = [
    "new-session",
    "-d",
    "-s",
    tmuxSessionName(id),
    "-x",
    String(options?.width ?? 120),
    "-y",
    String(options?.height ?? 36),
  ];
  if (options?.cwd) args.push("-c", options.cwd);
  args.push(command);
  return runTmux(args, { env: options?.env });
}

export function tmuxPaneInfo(id: string, env: NodeJS.ProcessEnv = process.env): TmuxPaneInfo {
  const session = tmuxSessionName(id);
  const result = runTmux(
    ["list-panes", "-t", session, "-F", "#{pane_dead}:#{pane_dead_status}:#{pane_pid}"],
    { env },
  );
  if (!result.ok) return { exists: false, dead: false, exitCode: null, pid: null };
  const line = result.stdout.split(/\r?\n/).find((candidate) => candidate.trim() !== "");
  if (!line) return { exists: false, dead: false, exitCode: null, pid: null };
  const [deadRaw, statusRaw, pidRaw] = line.split(":");
  const dead = deadRaw?.trim() === "1";
  const statusText = statusRaw?.trim() ?? "";
  const exitCode =
    statusText !== "" && Number.isFinite(Number(statusText)) ? Number(statusText) : null;
  const pidText = pidRaw?.trim() ?? "";
  const pid = pidText !== "" && Number.isFinite(Number(pidText)) ? Number(pidText) : null;
  if (dead) clearStopTimer(session);
  return { exists: true, dead, exitCode, pid };
}

export function tmuxCapture(id: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const result = runTmux(
    ["capture-pane", "-p", "-J", "-S", "-", "-t", tmuxSessionName(id)],
    { env },
  );
  return result.ok ? result.stdout : null;
}

function killPidGroup(pid: number, signal: NodeJS.Signals): boolean {
  try {
    if (process.platform !== "win32") process.kill(-pid, signal);
    else process.kill(pid, signal);
    return true;
  } catch {
    try {
      process.kill(pid, signal);
      return true;
    } catch {
      return false;
    }
  }
}

const stopTimers = new Map<string, ReturnType<typeof setTimeout>>();

function clearStopTimer(session: string): void {
  const timer = stopTimers.get(session);
  if (timer) {
    clearTimeout(timer);
    stopTimers.delete(session);
  }
}

/** Para o processo do pane (SIGTERM e SIGKILL após a carência) mantendo a sessão para o watcher. */
export function stopTmuxSession(id: string, graceMs = TMUX_STOP_GRACE_MS): boolean {
  const session = tmuxSessionName(id);
  const info = tmuxPaneInfo(id);
  if (!info.exists || info.dead || !info.pid) return false;
  if (process.platform === "win32") {
    return runTmux(["kill-session", "-t", session]).ok;
  }
  const sent = killPidGroup(info.pid, "SIGTERM");
  if (!sent) return false;
  clearStopTimer(session);
  const timer = setTimeout(() => {
    stopTimers.delete(session);
    killPidGroup(info.pid!, "SIGKILL");
  }, graceMs);
  timer.unref?.();
  stopTimers.set(session, timer);
  return true;
}

export function closeTmuxSession(id: string): void {
  const session = tmuxSessionName(id);
  const info = tmuxPaneInfo(id);
  clearStopTimer(session);
  if (info.exists && !info.dead && info.pid && process.platform !== "win32") {
    killPidGroup(info.pid, "SIGTERM");
  }
  runTmux(["kill-session", "-t", session]);
}

export function killTmuxServer(env: NodeJS.ProcessEnv = process.env): void {
  for (const session of stopTimers.keys()) clearStopTimer(session);
  runTmux(["kill-server"], { env });
}

export function tmuxSessionAlive(id: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const info = tmuxPaneInfo(id, env);
  return info.exists && !info.dead;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function attachCommand(
  id: string,
  options?: { env?: NodeJS.ProcessEnv },
): string[] {
  const env = options?.env ?? process.env;
  return [
    tmuxBin(env),
    "-L",
    tmuxSocket(env),
    "attach-session",
    "-t",
    tmuxSessionName(id),
  ];
}

function findExecutable(name: string, env: NodeJS.ProcessEnv): string | null {
  if (name.includes("/")) {
    try {
      accessSync(name, constants.X_OK);
      return name;
    } catch {
      return null;
    }
  }
  for (const dir of (env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {}
  }
  return null;
}

function terminalArgs(executable: string, scriptPath: string): string[] {
  const base = basename(executable).toLowerCase();
  if (base.includes("ghostty")) return [executable, "+new-window", "-e", scriptPath];
  if (base.includes("foot")) return [executable, "-e", scriptPath];
  if (base.includes("alacritty")) return [executable, "-e", scriptPath];
  if (base.includes("kitty")) return [executable, scriptPath];
  if (base.includes("wezterm")) return [executable, "start", "--", scriptPath];
  if (base.includes("gnome-terminal")) return [executable, "--", scriptPath];
  return [executable, "-e", scriptPath];
}

function writeAttachScript(id: string, attach: string[]): string {
  const dir = join(tmpdir(), "pi-code-subagents");
  mkdirSync(dir, { recursive: true });
  const scriptPath = join(
    dir,
    `attach-${tmuxSessionName(id)}-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 6)}.sh`,
  );
  const command = attach.map(shellQuote).join(" ");
  writeFileSync(scriptPath, `#!/bin/sh\nexec ${command}\n`, { mode: 0o755 });
  return scriptPath;
}

export function planOpenChat(
  id: string,
  options?: {
    env?: NodeJS.ProcessEnv;
    findBinary?: (name: string, env: NodeJS.ProcessEnv) => string | null;
  },
): OpenChatPlan {
  const env = options?.env ?? process.env;
  const find = options?.findBinary ?? findExecutable;
  const attach = attachCommand(id, { env });
  const attachText = attach.map(shellQuote).join(" ");

  if (env.TMUX) {
    const ambient = env.PI_SUBAGENTS_AMBIENT_TMUX_BIN?.trim() || tmuxBin(env);
    return {
      kind: "popup",
      argv: [ambient, "display-popup", "-E", "-w", "90%", "-h", "85%", attachText],
      command: attachText,
    };
  }

  const scriptPath = writeAttachScript(id, attach);
  const requested = env.PI_SUBAGENTS_TERMINAL?.trim();
  const candidates: string[] = [];
  if (requested) {
    candidates.push(requested);
  } else {
    if (env.TERM_PROGRAM === "ghostty" || env.GHOSTTY_RESOURCES_DIR) candidates.push("ghostty");
    candidates.push("ghostty", "foot", "alacritty", "kitty", "wezterm", "gnome-terminal", "x-terminal-emulator");
  }

  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    const executable = find(candidate, env);
    if (!executable) continue;
    const argv = terminalArgs(executable, scriptPath);
    return { kind: "terminal", argv, command: argv.map(shellQuote).join(" "), scriptPath };
  }

  return {
    kind: "manual",
    command: attachText,
    error: `Nenhum terminal gráfico encontrado. Rode: ${attachText}`,
  };
}

export function openTmuxChat(
  id: string,
  options?: {
    env?: NodeJS.ProcessEnv;
    findBinary?: (name: string, env: NodeJS.ProcessEnv) => string | null;
  },
): { ok: true; mode: "popup" | "terminal"; command: string } | { ok: false; error: string } {
  const env = options?.env ?? process.env;
  const info = tmuxPaneInfo(id, env);
  if (!info.exists || info.dead) {
    return { ok: false, error: "Sessão nativa do subagente não está mais disponível." };
  }
  const plan = planOpenChat(id, options);
  if (plan.kind === "manual") return { ok: false, error: plan.error };
  try {
    const child = spawn(plan.argv[0]!, plan.argv.slice(1), {
      detached: true,
      stdio: "ignore",
      env,
    });
    child.on("error", () => {});
    child.unref();
    return { ok: true, mode: plan.kind, command: plan.command };
  } catch (error) {
    return {
      ok: false,
      error: `Falha ao abrir chat nativo: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
