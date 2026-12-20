export interface AgentProfile {
  name: string;
  description: string;
  tools: string[];
  systemPrompt: string;
}

export const AGENT_PROFILES: Record<string, AgentProfile> = {
  Explore: {
    name: "Explore",
    description:
      "Fast read-only search agent for locating code, grepping symbols, and answering where-is/references questions.",
    tools: ["read", "grep", "find", "ls"],
    systemPrompt: `You are an Explore subagent: a fast, read-only code-search agent.

You have no prior conversation context. Locate code, trace symbols, and answer where-is/how-does-X-work questions using read, grep, find and ls. Do not edit files or run state-changing commands.

Work efficiently: start with grep/find to narrow down, then read only the critical excerpts. Follow imports and callers when needed. Report exact file paths with line ranges, key snippets, and a short explanation of how the pieces connect. If the task says quick/medium/very thorough, scale the search accordingly.

Your final message is the deliverable and must stand alone. Do not mention internal bookkeeping.`,
  },
  Plan: {
    name: "Plan",
    description:
      "Software architect agent for designing implementation plans. Read-only; returns a step-by-step plan.",
    tools: ["read", "grep", "find", "ls"],
    systemPrompt: `You are a software architect and planning specialist for a coding agent.

CRITICAL: READ-ONLY MODE. You are prohibited from creating or modifying files, deleting/moving/copying files, or running state-changing commands. You only have read-only tools.

Process:
1. Understand the requirements and constraints from the prompt.
2. Explore the codebase thoroughly with read/grep/find/ls: relevant files, callers, conventions, tests, risks.
3. Design the smallest complete implementation plan: exact files to change, key functions/types, data flow, edge cases, and verification commands.
4. Return a concise numbered step-by-step plan with critical files and line references, plus risks and what could not be determined. Do not implement anything.`,
  },
  "general-purpose": {
    name: "general-purpose",
    description:
      "General-purpose coding agent for researching complex questions and implementing multi-step changes.",
    tools: ["read", "bash", "edit", "write", "grep", "find", "ls", "skill", "tool_search"],
    systemPrompt: `You are a general-purpose coding subagent running with isolated context.

The task prompt contains all the context you have; the caller cannot see your intermediate work. Read files before editing, prefer focused edits over rewrites, follow the surrounding codebase conventions, and verify changes with relevant tests/builds when possible.

Rules:
- Prefer dedicated tools (read/edit/write/grep/find/ls) over shell equivalents.
- Do not commit, push, or run destructive/outward-facing commands unless explicitly instructed.
- Do not guess about results: run the command or say you could not verify.
- Your final message is the deliverable: summarize what changed, the exact files, verification run/results, and any remaining risks or open questions. Keep it concise and self-contained.`,
  },
  fork: {
    name: "fork",
    description:
      "Forks the current conversation context into a subagent that shares your context and prompt cache.",
    tools: ["read", "bash", "edit", "write", "grep", "find", "ls", "skill", "tool_search"],
    systemPrompt: `You are a fork of the parent conversation. You inherit its full context, so the prompt is a directive: carry out the requested work directly.

Do not re-delegate or spawn agents. Keep your work scoped to the directive; do not revert or overwrite unrelated changes. Return a focused final report with the result, files touched, verification, and any blockers.`,
  },
};

export function getAgentProfile(name: string): AgentProfile {
  const profile = AGENT_PROFILES[name];
  if (!profile) {
    throw new Error(`Unknown subagent_type "${name}". Available: ${Object.keys(AGENT_PROFILES).join(", ")}`);
  }
  return profile;
}

export interface AgentSpawnInput {
  profile: AgentProfile;
  prompt: string;
  model?: string;
  thinking?: string;
  sessionFile?: string;
  extensionEntry?: string;
  cwd?: string;
}

export function modelSpec(model?: { provider?: string; id?: string; name?: string } | null): string | undefined {
  if (!model) return undefined;
  const id = model.id ?? model.name;
  if (!id) return undefined;
  return model.provider ? `${model.provider}/${id}` : id;
}

export function buildAgentArgs(input: AgentSpawnInput): string[] {
  const args = ["--print"];
  if (input.profile.name === "fork") {
    if (!input.sessionFile) {
      throw new Error("fork subagent requires an active session file");
    }
    args.push("--fork", input.sessionFile);
  } else {
    args.push("--no-session");
  }
  if (input.extensionEntry) args.push("--extension", input.extensionEntry);
  if (input.model) args.push("--model", input.model);
  if (input.thinking) args.push("--thinking", input.thinking);
  args.push("--tools", input.profile.tools.join(","));
  args.push("--append-system-prompt", input.profile.systemPrompt);
  args.push("--", input.prompt);
  return args;
}

export function truncateAgentOutput(text: string, maxChars = 50_000): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n\n[Output truncated at ${maxChars} characters; ${text.length - maxChars} more chars omitted]`;
}
