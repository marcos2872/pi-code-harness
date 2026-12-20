import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Box, MouseRegion, Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";

export interface BackgroundResult {
  id: string;
  command: string;
  status: "completed" | "failed" | "timed_out";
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
  options: { cwd: string; timeoutMs?: number; shell?: string; id?: string },
): { id: string; done: Promise<BackgroundResult> } {
  const id = options.id ?? `bg-${randomUUID().slice(0, 8)}`;
  const startedAt = Date.now();
  const timeoutMs = options.timeoutMs ?? 600_000;
  const shell = options.shell || "bash";

  const done = new Promise<BackgroundResult>((resolve) => {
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
      output += chunk.toString("utf8");
      if (output.length > 200_000) output = output.slice(-200_000);
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree("SIGTERM");
      setTimeout(() => killTree("SIGKILL"), 2000).unref?.();
    }, timeoutMs);

    child.on("error", (err) => {
      clearTimeout(timer);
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
      clearTimeout(timer);
      const status: BackgroundResult["status"] = timedOut
        ? "timed_out"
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

  return { id, done };
}

const BashBackgroundParams = Type.Object({
  command: Type.String({ description: "Shell command to run in the background" }),
  timeout: Type.Optional(
    Type.Number({ description: "Optional timeout in seconds (default 600, max 7200)" }),
  ),
  description: Type.Optional(Type.String({ description: "Short description of what the command does" })),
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

const PREVIEW_HEAD_TAIL_LINES = 5;

export function truncateOutputPreview(output: string): string {
  const lines = output.split(/\r?\n/);
  if (lines.length <= PREVIEW_HEAD_TAIL_LINES * 2) return output;
  const omitted = lines.length - PREVIEW_HEAD_TAIL_LINES * 2;
  return [
    ...lines.slice(0, PREVIEW_HEAD_TAIL_LINES),
    `… ${omitted} lines omitted …`,
    ...lines.slice(-PREVIEW_HEAD_TAIL_LINES),
  ].join("\n");
}

export function installBackgroundBash(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "bash_background",
    label: "Bash Background",
    description:
      "Run a shell command in the background and return immediately with an id. On exit or timeout, a task-notification with the output is delivered to you. Use for long-running builds, tests, servers or other work that should not block the current turn.",
    parameters: BashBackgroundParams,
    exposure: "deferred",
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const timeoutSeconds = Math.min(Math.max(params.timeout ?? 600, 1), 7200);
      const { id, done } = runBackgroundCommand(params.command, {
        cwd: ctx.cwd,
        timeoutMs: timeoutSeconds * 1000,
      });
      void done.then((result) => {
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
      };
    },
  });

  if (typeof pi.registerMessageRenderer !== "function") return;
  pi.registerMessageRenderer("pi-code.bash-background", (message, options, theme) => {
    const content = typeof message.content === "string"
      ? message.content
      : message.content.filter((part) => part.type === "text").map((part) => part.text).join("\n");
    const data = parseNotification(content);
    const failed = data.status !== "completed" || (data.exitCode !== "" && data.exitCode !== "0");
    const bgFn = failed
      ? (text: string) => theme.bg("toolErrorBg", text)
      : (text: string) => theme.bg("toolSuccessBg", text);
    const icon = failed ? theme.fg("error", "✗") : theme.fg("success", "✓");
    const statusLabel = data.status || "completed";
    const exitTag = data.exitCode ? ` · exit ${data.exitCode}` : "";
    const header = `${icon} ${theme.fg("toolTitle", theme.bold("background"))} ${theme.fg("dim", `— ${statusLabel}${exitTag}`)}`;
    const commandLine = data.command ? theme.fg("dim", `$ ${data.command.split("\n")[0]}`) : "";
    const expandHint = typeof options.keyHint === "function"
      ? options.keyHint("app.tools.expand", "to expand")
      : "click to expand";
    const collapseHint = typeof options.keyHint === "function"
      ? options.keyHint("app.tools.expand", "to collapse")
      : "click to collapse";

    const box = new Box(options.outputPad ?? 1, 1, bgFn);
    let expanded = options.expanded ?? false;
    const redraw = () => {
      box.clear();
      const lines = [header];
      if (commandLine) lines.push(commandLine);
      if (expanded) {
        lines.push("", truncateOutputPreview(data.output || "(no output)"));
        lines.push("", theme.fg("muted", collapseHint));
      } else {
        lines.push(theme.fg("muted", expandHint));
      }
      box.addChild(new Text(lines.join("\n"), 0, 0));
    };
    redraw();

    return new MouseRegion(box, (event) => {
      if (event.type !== "click" || event.button !== "left") return undefined;
      expanded = !expanded;
      redraw();
      return { handled: true };
    });
  });
}
