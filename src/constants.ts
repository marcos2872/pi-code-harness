export const DEFERRED_TOOL_NAMES = [
  "task_create",
  "task_update",
  "task_get",
  "task_list",
  "enter_plan_mode",
  "exit_plan_mode",
  "bash_background",
] as const;

export const AGENT_TYPE_SUMMARIES: { name: string; description: string }[] = [
  {
    name: "Explore",
    description:
      "Fast read-only search agent for locating code, grepping symbols, and answering where-is/references questions.",
  },
  {
    name: "Plan",
    description:
      "Software architect agent for designing implementation plans. Read-only; returns a step-by-step plan.",
  },
  {
    name: "general-purpose",
    description:
      "General-purpose coding agent for researching complex questions and implementing multi-step changes.",
  },
  {
    name: "fork",
    description:
      "Forks the current conversation context into a subagent that shares your context and prompt cache.",
  },
];
