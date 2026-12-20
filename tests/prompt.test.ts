import test from "node:test";
import assert from "node:assert/strict";
import { buildClaudePrompt, toolsFromSystemPromptOptions } from "../src/prompt.ts";

test("prompt includes the adapted Claude Code sections", () => {
  const prompt = buildClaudePrompt({
    tools: [
      { name: "read", snippet: "Read file contents" },
      { name: "bash", snippet: "Execute shell commands" },
    ],
    guidelines: ["Use read before edit."],
  });

  for (const heading of [
    "# System",
    "# Doing tasks",
    "# Executing actions with care",
    "# Using your tools",
    "# Tone and style",
    "# Text output",
    "# Context management",
    "# Available tools",
  ]) {
    assert.ok(prompt.includes(heading), `missing heading ${heading}`);
  }
  assert.ok(prompt.includes("- read: Read file contents"));
  assert.ok(prompt.includes("- bash: Execute shell commands"));
  assert.ok(prompt.includes("Use read before edit."));
  assert.ok(prompt.includes("tool_search"));
  assert.ok(prompt.includes("task_create"));
  assert.ok(prompt.includes("exit_plan_mode"));
  assert.ok(!prompt.includes("{{TOOLS}}"));
});

test("prompt adapts Claude tool names to Pi tool names", () => {
  const prompt = buildClaudePrompt();
  for (const claudeName of ["Bash(", "TodoWrite", "WebFetch", "EnterPlanMode", "TaskUpdate("]) {
    assert.ok(!prompt.includes(claudeName), `unadapted claude name: ${claudeName}`);
  }
  for (const piName of ["bash", "edit", "write", "read", "task_update", "skill", "agent"]) {
    assert.ok(prompt.includes(piName), `missing pi tool name: ${piName}`);
  }
});

test("toolsFromSystemPromptOptions hides tools and preserves snippets", () => {
  const tools = toolsFromSystemPromptOptions({
    selectedTools: ["read", "bash", "secret_tool"],
    hiddenTools: ["secret_tool"],
    toolSnippets: { read: "Read file contents", bash: "Execute shell commands" },
  });
  assert.deepEqual(tools, [
    { name: "read", snippet: "Read file contents" },
    { name: "bash", snippet: "Execute shell commands" },
  ]);
});

test("buildClaudePrompt keeps dollar sequences from tool snippets literal", () => {
  const prompt = buildClaudePrompt({ tools: [{ name: "x", snippet: "cost $& and $'" }] });
  assert.ok(prompt.includes("- x: cost $& and $'"));
});
