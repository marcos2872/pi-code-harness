import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { AGENT_TYPE_SUMMARIES, DEFERRED_TOOL_NAMES } from "./constants.ts";

export interface GitSummary {
  branch: string;
  mainBranch: string;
  status: string;
  recentCommits: string[];
}

export interface SessionReminderInput {
  cwd: string;
  date: string;
  git: GitSummary | null;
  platform?: string;
  shell?: string;
  osVersion?: string;
  model?: { name?: string; id?: string; provider?: string };
  deferredTools?: readonly string[];
  codemode?: boolean;
  agents?: { name: string; description: string }[];
  rules?: { path: string; content: string }[];
  attribution?: string;
}

function git(cwd: string, args: string[]): string | null {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      timeout: 2500,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

export function readGitSummary(cwd: string): GitSummary | null {
  const inside = git(cwd, ["rev-parse", "--is-inside-work-tree"]);
  if (inside !== "true") return null;
  const branch = git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]) ?? "(detached)";
  let mainBranch = "main";
  const originHead = git(cwd, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  if (originHead) mainBranch = originHead.replace(/^[^/]+\//, "");
  else if (git(cwd, ["show-ref", "--verify", "--quiet", "refs/heads/master"]) !== null) mainBranch = "master";
  const status = git(cwd, ["status", "--short"]) || "(clean)";
  const log = git(cwd, ["log", "-5", "--oneline"]) || "(no commits)";
  return {
    branch,
    mainBranch,
    status,
    recentCommits: log.split("\n").filter(Boolean),
  };
}

export function discoverRuleFiles(cwd: string): { path: string; content: string }[] {
  const root = resolve(cwd, ".pi", "rules");
  if (!existsSync(root)) return [];
  const out: { path: string; content: string }[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else if (st.isFile() && entry.endsWith(".md")) {
        out.push({ path: relative(cwd, full), content: readFileSync(full, "utf8") });
      }
    }
  };
  walk(root);
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

export function buildSessionReminders(input: SessionReminderInput): string[] {
  const blocks: string[] = [];
  const deferred = input.deferredTools ?? DEFERRED_TOOL_NAMES;
  const agents = input.agents ?? AGENT_TYPE_SUMMARIES;

  const env = [
    "# Environment",
    ` - Primary working directory: ${input.cwd}`,
    ` - Is a git repository: ${input.git ? "true" : "false"}`,
    ` - Platform: ${input.platform ?? process.platform}`,
    ` - Shell: ${input.shell ?? "unknown"}`,
    ` - OS Version: ${input.osVersion ?? "unknown"}`,
  ];
  if (input.model) {
    const parts = [input.model.provider, input.model.name ?? input.model.id].filter(Boolean);
    if (parts.length > 0) env.push(` - Model: ${parts.join(" / ")}`);
  }
  blocks.push(`<system-reminder>\n${env.join("\n")}\n</system-reminder>`);

  if (input.git) {
    const g = input.git;
    blocks.push(
      `<system-reminder>\n# gitStatus\nCurrent branch: ${g.branch}\n\nMain branch: ${g.mainBranch}\n\nStatus:\n${
        g.status
      }\n\nRecent commits:\n${g.recentCommits.join("\n") || "(no commits)"}\n</system-reminder>`,
    );
  }

  if (deferred.length > 0) {
    const intro = input.codemode
      ? "The following deferred tools are available via tool_search or from codemode scripts (tools.<name>(args); api() shows their signatures). Their schemas are NOT declared directly — call tool_search with the tool name or keywords first to declare them, or call them inside a codemode script:"
      : "The following deferred tools are available via tool_search. Their schemas are NOT loaded — call tool_search with the tool name or keywords first, then call the tool on the following turn:";
    blocks.push(`<system-reminder>\n${intro}\n${deferred.join("\n")}\n</system-reminder>`);
  }

  if (agents.length > 0) {
    blocks.push(
      `<system-reminder>\nAvailable agent types for the subagent tool:\n${agents
        .map((a) => `- ${a.name}: ${a.description}`)
        .join("\n")}\n</system-reminder>`,
    );
  }

  if (input.rules && input.rules.length > 0) {
    blocks.push(
      `<system-reminder>\n# Project rules (.pi/rules)\nBe sure to follow these project instructions; they override default behavior when they conflict.\n\n${input.rules
        .map((r) => `## ${r.path}\n${r.content.trim()}`)
        .join("\n\n")}\n</system-reminder>`,
    );
  }

  blocks.push(`<system-reminder>\nToday's date is ${input.date}.\n</system-reminder>`);

  blocks.push(
    `<system-reminder>\nAttribution for git commits and pull requests you create from here on:
- End git commit messages with:
Co-Authored-By: ${input.attribution ?? "Pi Coding Agent <noreply@pi.dev>"}
- End pull request descriptions with:
🤖 Generated with Pi
</system-reminder>`,
  );

  return blocks;
}

export function installReminders(pi: ExtensionAPI): void {
  let cachedContext = "";

  const refresh = (ctx: ExtensionContext) => {
    const model = ctx.model ? { name: ctx.model.name, id: ctx.model.id, provider: ctx.model.provider } : undefined;
    const registered = typeof pi.getAllTools === "function" ? pi.getAllTools() : null;
    const names = registered ? new Set(registered.map((tool) => tool.name)) : null;
    const deferredTools = names
      ? names.has("tool_search") || names.has("codemode")
        ? DEFERRED_TOOL_NAMES.filter((name) => names.has(name))
        : []
      : undefined;
    const agents = names ? (names.has("subagent") ? AGENT_TYPE_SUMMARIES : []) : undefined;
    const codemode = names ? names.has("codemode") : false;
    cachedContext = buildSessionReminders({
      cwd: ctx.cwd,
      date: new Date().toISOString().slice(0, 10),
      git: readGitSummary(ctx.cwd),
      model,
      deferredTools,
      codemode,
      agents,
      rules: discoverRuleFiles(ctx.cwd),
    }).join("\n\n");
  };

  pi.on("session_start", (_event, ctx) => {
    refresh(ctx);
  });

  pi.on("resources_discover", async (_event, ctx) => {
    const skills: string[] = [];
    const prompts: string[] = [];
    const skillsDir = join(ctx.cwd, ".pi", "skills");
    const promptsDir = join(ctx.cwd, ".pi", "prompts");
    if (existsSync(skillsDir)) skills.push(skillsDir);
    if (existsSync(promptsDir)) prompts.push(promptsDir);
    return { skillPaths: skills, promptPaths: prompts };
  });

  pi.on("before_agent_start", async (event, ctx) => {
    refresh(ctx);
    event.systemPromptOptions.sections.pi_code_context = cachedContext;
  });
}
