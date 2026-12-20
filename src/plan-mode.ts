import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { isSafePlanCommand } from "./plan-mode-core.ts";

const PLAN_ENTRY = "claude-harness.plan-mode";
const WRITE_TOOLS = new Set(["edit", "write"]);
const SHELL_TOOLS = new Set(["bash", "powershell", "bash_background"]);
const READ_ONLY_AGENTS = new Set(["Explore", "Plan"]);

const ExitPlanParams = Type.Object({
  plan: Type.String({ description: "The complete implementation plan to present for approval" }),
});

const PLAN_PROMPT = `Plan mode is active. You are in a read-only exploration and planning phase. Do NOT edit or write files, and do not run commands that change state. Use read-only tools and safe bash commands to investigate, then produce a concrete numbered plan. When the plan is ready, call exit_plan_mode with the complete plan; wait for user approval before implementing.`;

export function installPlanMode(pi: ExtensionAPI): void {
  let enabled = false;
  let plan = "";
  let toolsBefore: string[] | undefined;

  pi.registerFlag("claude-plan-auto-approve", {
    description: "Allow exit_plan_mode without UI confirmation (não recomendado fora de automação)",
    type: "boolean",
    default: false,
  });

  const persist = () =>
    pi.appendEntry(PLAN_ENTRY, { enabled, plan, toolsBefore: toolsBefore ? [...toolsBefore] : undefined });

  const setStatus = (ctx: ExtensionContext) => {
    const ui = ctx.ui as any;
    if (enabled && typeof ui?.setStatus === "function") ui.setStatus("plan-mode", "⏸ plan");
    else if (typeof ui?.setStatus === "function") ui.setStatus("plan-mode", undefined);
  };

  const applyReadOnly = () => {
    if (toolsBefore === undefined) toolsBefore = pi.getActiveTools();
    pi.setActiveTools(pi.getActiveTools().filter((name) => !WRITE_TOOLS.has(name)));
  };

  const restoreTools = () => {
    if (toolsBefore !== undefined) {
      pi.setActiveTools(toolsBefore);
      toolsBefore = undefined;
    } else if (typeof pi.getActiveTools === "function") {
      const active = pi.getActiveTools();
      const restored = [...active];
      for (const name of ["edit", "write"]) if (!restored.includes(name)) restored.push(name);
      pi.setActiveTools(restored);
    }
  };

  const restore = (ctx: ExtensionContext) => {
    let latest: any;
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type === "custom" && (entry as any).customType === PLAN_ENTRY) {
        latest = (entry as any).data;
      }
    }
    enabled = latest?.enabled === true;
    plan = typeof latest?.plan === "string" ? latest.plan : "";
    toolsBefore = Array.isArray(latest?.toolsBefore) ? latest.toolsBefore : undefined;
    if (enabled) applyReadOnly();
    else restoreTools();
    setStatus(ctx);
  };

  const enter = (ctx: ExtensionContext) => {
    if (enabled) return;
    enabled = true;
    plan = "";
    applyReadOnly();
    persist();
    setStatus(ctx);
    ctx.ui.notify("Plan mode enabled: edit/write disabled; bash restricted to read-only commands.", "info");
  };

  const exit = async (planText: string, ctx: ExtensionContext): Promise<{ approved: boolean; message: string }> => {
    plan = planText.trim();
    if (!enabled) return { approved: false, message: "You are not in plan mode." };
    if (!plan) throw new Error("plan must not be empty");

    let approved: boolean;
    if (ctx.hasUI) {
      approved = await ctx.ui.confirm("Approve plan and exit plan mode?", plan.slice(0, 4000));
    } else if (pi.getFlag("claude-plan-auto-approve") === true) {
      approved = true;
    } else {
      return {
        approved: false,
        message:
          "Plan approval requires an interactive UI (or --claude-plan-auto-approve in automation). Stay read-only and keep refining the plan.",
      };
    }

    if (!approved) {
      persist();
      return { approved: false, message: "The user declined the plan. Stay in plan mode and revise it." };
    }

    enabled = false;
    restoreTools();
    persist();
    setStatus(ctx);
    return {
      approved: true,
      message: "User has approved your plan. You can now start coding. Start with updating your task list if applicable.",
    };
  };

  pi.on("session_start", (_event, ctx) => restore(ctx));
  pi.on("session_tree", (_event, ctx) => restore(ctx));

  pi.on("before_agent_start", (event) => {
    if (enabled) {
      event.systemPromptOptions.sections.plan_mode = plan ? `${PLAN_PROMPT}\n\nCurrent draft plan:\n${plan}` : PLAN_PROMPT;
    } else {
      delete event.systemPromptOptions.sections.plan_mode;
    }
  });

  pi.on("tool_call", (event) => {
    if (!enabled) return undefined;
    if (WRITE_TOOLS.has(event.toolName)) {
      return {
        block: true,
        reason: `Plan mode is active: ${event.toolName} is disabled until the user approves the plan.`,
      };
    }
    if (event.toolName === "agent") {
      const subtype = (event.input as { subagent_type?: unknown }).subagent_type;
      if (typeof subtype !== "string" || !READ_ONLY_AGENTS.has(subtype)) {
        return {
          block: true,
          reason: "Plan mode is active: only read-only agents (Explore, Plan) are allowed.",
        };
      }
      return undefined;
    }
    if (SHELL_TOOLS.has(event.toolName)) {
      const command = (event.input as { command?: unknown }).command;
      if (typeof command === "string" && !isSafePlanCommand(command)) {
        return { block: true, reason: `Plan mode: command blocked (not allowlisted). ${command}` };
      }
    }
    return undefined;
  });

  pi.registerTool({
    name: "enter_plan_mode",
    label: "Enter Plan Mode",
    description:
      "Enter read-only plan mode: edit/write are disabled and bash is restricted to read-only commands. Use it to investigate and design a plan before implementation.",
    parameters: Type.Object({}),
    exposure: "deferred",
    async execute(_id, _params, _signal, _onUpdate, ctx) {
      enter(ctx);
      return { content: [{ type: "text" as const, text: "Plan mode enabled. Explore read-only and call exit_plan_mode with a plan." }], details: { enabled } };
    },
  });

  pi.registerTool({
    name: "exit_plan_mode",
    label: "Exit Plan Mode",
    description:
      "Present the complete plan for user approval and, if approved, exit plan mode and restore edit/write tools.",
    parameters: ExitPlanParams,
    exposure: "deferred",
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const result = await exit(params.plan, ctx);
      return {
        content: [{ type: "text" as const, text: result.message }],
        details: { approved: result.approved },
      };
    },
  });

  pi.registerCommand("plan", {
    description: "Toggle plan mode (read-only exploration with plan approval)",
    handler: async (args, ctx) => {
      const arg = args.trim().toLowerCase();
      const shouldEnable = arg === "on" ? true : arg === "off" ? false : !enabled;
      if (shouldEnable && !enabled) enter(ctx);
      else if (!shouldEnable && enabled) {
        enabled = false;
        restoreTools();
        persist();
        setStatus(ctx);
        ctx.ui.notify("Plan mode disabled.", "info");
      } else {
        ctx.ui.notify(`Plan mode already ${enabled ? "enabled" : "disabled"}.`, "info");
      }
    },
  });
}
