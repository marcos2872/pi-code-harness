import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { createCollapsibleMessage } from "../pi/lib/collapsible-message.ts";
import { BackgroundShellStore } from "./background-shells.ts";

export interface BackgroundResult {
  id: string;
  command: string;
  status: "completed" | "failed" | "timed_out" | "stopped";
  exitCode: number | null;
  output: string;
  durationMs: number;
}

function tail(text: string, maxChars = 8000): string {
  if (text.length <= maxChars) return text;
  return `[... ${text.length - maxChars} chars omitted ...]\n${text.slice(-maxChars)}`;
}

export function runBackgroundCommand(
  command: string,
  options: {
    cwd: string;
    timeoutMs?: number;
    shell?: string;
    id?: string;
    onOutput?: (chunk: string) => void;
  },
): { id: string; done: Promise<BackgroundResult>; stop: () => boolean } {
  const id = options.id ?? `bg-${randomUUID().slice(0, 8)}`;
  const startedAt = Date.now();
  const timeoutMs = options.timeoutMs ?? 600_000;
  const shell = options.shell || "bash";

  let finished = false;
  let stopRequested = false;
  let forceKillTimer: ReturnType<typeof setTimeout> | undefined;

  const detached = process.platform !== "win32";
  const child = spawn(shell, ["-lc", command], {
    cwd: options.cwd,
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
    detached,
  });
  const killTree = (sig: NodeJS.Signals) => {
    try {
      if (detached && child.pid) process.kill(-child.pid, sig);
      else child.kill(sig);
    } catch {
      try {
        child.kill(sig);
      } catch {}
    }
  };

  let output = "";
  const append = (chunk: Buffer) => {
    const text = chunk.toString("utf8");
    output += text;
    if (output.length > 200_000) output = output.slice(-200_000);
    options.onOutput?.(text);
  };
  child.stdout.on("data", append);
  child.stderr.on("data", append);

  let timedOut = false;
  const timer = setTimeout(() => {
    if (finished || stopRequested) return;
    timedOut = true;
    killTree("SIGTERM");
    forceKillTimer = setTimeout(() => killTree("SIGKILL"), 2000);
    forceKillTimer.unref?.();
  }, timeoutMs);

  const done = new Promise<BackgroundResult>((resolve) => {
    child.on("error", (err) => {
      finished = true;
      clearTimeout(timer);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      resolve({
        id,
        command,
        status: "failed",
        exitCode: null,
        output: `Failed to start command: ${err.message}`,
        durationMs: Date.now() - startedAt,
      });
    });

    child.on("close", (code) => {
      finished = true;
      clearTimeout(timer);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      const status: BackgroundResult["status"] = timedOut
        ? "timed_out"
        : stopRequested
          ? "stopped"
          : code === 0
            ? "completed"
            : "failed";
      resolve({
        id,
        command,
        status,
        exitCode: code,
        output: tail(output.trim()),
        durationMs: Date.now() - startedAt,
      });
    });
  });

  const stop = (): boolean => {
    if (finished || stopRequested || child.exitCode !== null) return false;
    stopRequested = true;
    killTree("SIGTERM");
    forceKillTimer = setTimeout(() => killTree("SIGKILL"), 2000);
    forceKillTimer.unref?.();
    return true;
  };

  return { id, done, stop };
}

const BashBackgroundParams = Type.Object({
  command: Type.String({ description: "Shell command to run in the background" }),
  timeout: Type.Optional(
    Type.Number({ description: "Optional timeout in seconds (default 600, max 7200)" }),
  ),
  description: Type.Optional(Type.String({ description: "Short description of what the command does" })),
});

const BashBackgroundOutput = Type.Object({
  id: Type.String(),
  command: Type.String(),
});

function formatNotification(result: BackgroundResult): string {
  const body = result.output || "(no output)";
  return `<task-notification>
<task-id>${result.id}</task-id>
<status>${result.status}</status>
<exit-code>${result.exitCode ?? "none"}</exit-code>
<command>${result.command}</command>
<output>
${body}
</output>
</task-notification>`;
}

interface NotificationFields {
  status: string;
  exitCode: string;
  command: string;
  output: string;
}

function parseNotification(content: string): NotificationFields {
  const field = (tag: string) =>
    content.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))?.[1] ?? "";
  const output = content.match(/<output>\n?([\s\S]*?)\n?<\/output>\s*<\/task-notification>/)?.[1] ?? "";
  return {
    status: field("status"),
    exitCode: field("exit-code"),
    command: field("command"),
    output,
  };
}

export function installBackgroundBash(
  pi: ExtensionAPI,
  store = new BackgroundShellStore(),
): BackgroundShellStore {
  pi.registerTool({
    name: "bash_background",
    label: "Bash Background",
    description:
      "Run a shell command in the background and return immediately with an id. On exit or timeout, a task-notification with the output is delivered to you. Use for long-running builds, tests, servers or other work that should not block the current turn.",
    parameters: BashBackgroundParams,
    outputSchema: BashBackgroundOutput,
    exposure: "codemode",
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const timeoutSeconds = Math.min(Math.max(params.timeout ?? 600, 1), 7200);
      const id = `bg-${randomUUID().slice(0, 8)}`;
      const handle = runBackgroundCommand(params.command, {
        cwd: ctx.cwd,
        timeoutMs: timeoutSeconds * 1000,
        id,
        onOutput: (chunk) => store.appendOutput(id, chunk),
      });
      store.start(
        {
          id,
          command: params.command,
          description: params.description,
          cwd: ctx.cwd,
          startedAt: Date.now(),
        },
        () => handle.stop(),
      );
      void handle.done.then((result) => {
        store.finish(id, { status: result.status, exitCode: result.exitCode });
        if (typeof pi.sendMessage !== "function") return;
        pi.sendMessage(
          { customType: "pi-code.bash-background", content: formatNotification(result), display: true },
          { triggerTurn: true, deliverAs: "followUp" },
        );
      });
      return {
        content: [
          {
            type: "text" as const,
            text: `Started background command #${id}: ${params.command}. You will be notified when it finishes; do not poll with sleep.`,
          },
        ],
        details: { id, command: params.command },
        structuredContent: { id, command: params.command },
      };
    },
  });

  if (typeof pi.registerMessageRenderer === "function") {
    pi.registerMessageRenderer("pi-code.bash-background", (message, options, theme) => {
      const content = typeof message.content === "string"
        ? message.content
        : message.content.filter((part) => part.type === "text").map((part) => part.text).join("\n");
      const data = parseNotification(content);
      const stopped = data.status === "stopped";
      const failed = !stopped && (data.status !== "completed" || (data.exitCode !== "" && data.exitCode !== "0"));
      const bgFn = stopped
        ? (text: string) => theme.bg("toolPendingBg", text)
        : failed
          ? (text: string) => theme.bg("toolErrorBg", text)
          : (text: string) => theme.bg("toolSuccessBg", text);
      const icon = stopped ? theme.fg("warning", "■") : failed ? theme.fg("error", "✗") : theme.fg("success", "✓");
      const statusLabel = data.status || "completed";
      const exitTag = data.exitCode ? ` · exit ${data.exitCode}` : "";
      const header = `${icon} ${theme.fg("toolTitle", theme.bold("background"))} ${theme.fg("dim", `— ${statusLabel}${exitTag}`)}`;
      const commandLine = data.command ? theme.fg("dim", `$ ${data.command.split("\n")[0]}`) : "";

      return createCollapsibleMessage({
        theme,
        bg: bgFn,
        header,
        collapsedExtra: commandLine ? [commandLine] : [],
        body: data.output || "(no output)",
        expanded: options.expanded,
        outputPad: options.outputPad,
        keyHint: options.keyHint,
      });
    });
  }

  return store;
}
