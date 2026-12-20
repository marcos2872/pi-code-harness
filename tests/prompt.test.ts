import test from "node:test";
import assert from "node:assert/strict";
import { buildPiCodePrompt, toolsFromSystemPromptOptions } from "../src/prompt.ts";

test("prompt includes the adapted pi-code sections", () => {
  const prompt = buildPiCodePrompt({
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

test("prompt adapts foreign tool names to Pi tool names", () => {
  const prompt = buildPiCodePrompt();
  for (const foreignName of ["Bash(", "TodoWrite", "WebFetch", "EnterPlanMode", "TaskUpdate("]) {
    assert.ok(!prompt.includes(foreignName), `unadapted foreign name: ${foreignName}`);
  }
  for (const piName of ["bash", "edit", "write", "read", "task_update", "skill", "subagent", "subagent_message", "subagents_list", "ask_question", "ask_user_question", "web_fetch", "browser_tabs_context"]) {
    assert.ok(prompt.includes(piName), `missing pi tool name: ${piName}`);
  }
  assert.ok(!prompt.includes("### agent\n"), "legacy agent manual should be gone");
});

test("prompt includes pi-code manuals for integrated tools", () => {
  const prompt = buildPiCodePrompt();
  for (const manual of [
    "### subagent\n",
    "### subagent_message\n",
    "### subagents_list\n",
    "### ask_question\n",
    "### ask_user_question\n",
    "### web_fetch\n",
    "### browser tools (when available)\n",
    "### codemode (when available)\n",
  ]) {
    assert.ok(prompt.includes(manual), `missing manual: ${manual.trim()}`);
  }
  assert.match(prompt, /## Tool manuals/);
  assert.ok(!prompt.includes("subagent_type"));
  assert.ok(!prompt.includes("run_in_background"));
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

test("buildPiCodePrompt keeps dollar sequences from tool snippets literal", () => {
  const prompt = buildPiCodePrompt({ tools: [{ name: "x", snippet: "cost $& and $'" }] });
  assert.ok(prompt.includes("- x: cost $& and $'"));
});
