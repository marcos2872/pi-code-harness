import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { buildAgentArgs, getAgentProfile, modelSpec, truncateAgentOutput } from "./agents-core.ts";

const EXTENSION_ENTRY = fileURLToPath(new URL("./index.ts", import.meta.url));

const AgentParams = Type.Object({
  description: Type.String({ description: "Short 3-5 word description of the task" }),
  prompt: Type.String({ description: "Self-contained task prompt for the agent" }),
  subagent_type: Type.Optional(
    Type.String({
      description:
        "Agent profile: Explore (read-only search), Plan (read-only architect), general-purpose, or fork (inherits this conversation context)",
    }),
  ),
  model: Type.Optional(Type.String({ description: "Optional provider/model override" })),
  thinking: Type.Optional(Type.String({ description: "Optional thinking level override" })),
  run_in_background: Type.Optional(
    Type.Boolean({ description: "Run in background and return immediately; a notification arrives when done" }),
  ),
});

interface ChildResult {
  code: number | null;
  output: string;
  timedOut: boolean;
}

function runPi(cmd: string, args: string[], cwd: string, signal?: AbortSignal): Promise<ChildResult> {
  return new Promise((resolve) => {
    const detached = process.platform !== "win32";
    const child = spawn(cmd, args, { cwd, env: process.env, stdio: ["ignore", "pipe", "pipe"], detached });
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
    let stdout = "";
    let stderr = "";
    const append = (current: string, chunk: Buffer) => {
      const next = current + chunk.toString("utf8");
      return next.length > 200_000 ? next.slice(-200_000) : next;
    };
    child.stdout.on("data", (chunk: Buffer) => (stdout = append(stdout, chunk)));
    child.stderr.on("data", (chunk: Buffer) => (stderr = append(stderr, chunk)));
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      killTree("SIGTERM");
      setTimeout(() => killTree("SIGKILL"), 2000).unref?.();
    }, 600_000);
    const onAbort = () => {
      killTree("SIGTERM");
      setTimeout(() => killTree("SIGKILL"), 2000).unref?.();
    };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }
    child.on("error", (err) => {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", onAbort);
      resolve({ code: null, output: `Failed to start agent: ${err.message}`, timedOut: false });
    });
    child.on("close", (code) => {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", onAbort);
      const output = [stdout.trim(), stderr.trim()].filter(Boolean).join("\n\n");
      resolve({ code, output, timedOut });
    });
  });
}

function notify(pi: ExtensionAPI, content: string): void {
  if (typeof pi.sendMessage !== "function") return;
  pi.sendMessage(
    { customType: "claude-harness.agent", content, display: true },
    { triggerTurn: true, deliverAs: "followUp" },
  );
}

export function installAgents(pi: ExtensionAPI): void {
  let counter = 0;

  pi.registerTool({
    name: "agent",
    label: "Agent",
    description:
      "Launch a subagent with isolated context. Use Explore for read-only code search, Plan for read-only architecture planning, general-purpose for full multi-step coding tasks, or fork to inherit this conversation's context. Provide a self-contained prompt; fresh agents do not see this conversation. Background agents return immediately and notify on completion.",
    parameters: AgentParams,
    async execute(_id, params, signal, _onUpdate, ctx: ExtensionContext) {
      const profile = getAgentProfile(params.subagent_type ?? "general-purpose");
      const sessionFile = ctx.sessionManager.getSessionFile?.() ?? undefined;
      const args = buildAgentArgs({
        profile,
        prompt: params.prompt,
        model: params.model ?? modelSpec(ctx.model),
        thinking: params.thinking ?? ctx.thinkingLevel,
        sessionFile,
        extensionEntry: EXTENSION_ENTRY,
      });
      const cmd = process.env.PI_BIN || "pi";
      const id = ++counter;

      if (params.run_in_background) {
        void runPi(cmd, args, ctx.cwd, undefined).then((result) => {
          const status = result.timedOut ? "timed out" : result.code === 0 ? "completed" : "failed";
          const output = truncateAgentOutput(result.output || "(no output)");
          notify(
            pi,
            `<task-notification>\n<task-id>agent-${id}</task-id>\n<status>${status}</status>\n<summary>${params.description}</summary>\n<output>\n${output}\n</output>\n</task-notification>`,
          );
        });
        return {
          content: [
            {
              type: "text" as const,
              text: `Started background ${profile.name} agent #agent-${id}. A completion notification will arrive later; do not poll or fabricate its result.`,
            },
          ],
          details: { agent: profile.name, id, background: true },
        };
      }

      const result = await runPi(cmd, args, ctx.cwd, signal);
      const output = truncateAgentOutput(result.output || "(agent produced no output)");
      const prefix = result.timedOut
        ? "[Agent timed out]\n"
        : result.code !== 0
          ? `[Agent exited with code ${result.code}]\n`
          : "";
      return {
        content: [{ type: "text" as const, text: `${prefix}${output}` }],
        details: { agent: profile.name, id, background: false, exitCode: result.code },
      };
    },
  });
}
