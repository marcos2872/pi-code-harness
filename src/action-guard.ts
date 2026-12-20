import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { classifyAction } from "./action-guard-core.ts";

const SHELL_TOOLS = new Set(["bash", "powershell", "bash_background"]);

export function installActionGuard(pi: ExtensionAPI): void {
  pi.on("tool_call", async (event, ctx) => {
    if (!SHELL_TOOLS.has(event.toolName)) return undefined;
    const input = event.input as { command?: unknown };
    if (typeof input.command !== "string") return undefined;
    const classification = classifyAction(input.command);
    if (classification.action === "allow") return undefined;

    const message = `Action requires confirmation (${classification.reason}):\n${input.command}`;
    if (!ctx.hasUI) {
      return { block: true, reason: `Blocked: ${classification.reason} requires user confirmation, but no UI is available.` };
    }
    const approved = await ctx.ui.confirm("Confirm risky action?", message);
    if (!approved) return { block: true, reason: "Blocked by user" };
    return undefined;
  });
}
