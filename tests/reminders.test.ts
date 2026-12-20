import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSessionReminders, discoverRuleFiles, installReminders, readGitSummary } from "../src/reminders.ts";

test("buildSessionReminders contains env, git, deferred, agents, date and attribution", () => {
  const blocks = buildSessionReminders({
    cwd: "/tmp/proj",
    date: "2026-12-20",
    git: {
      branch: "feature/x",
      mainBranch: "main",
      status: " M a.ts",
      recentCommits: ["abc123 init"],
    },
    model: { provider: "opencode-go", name: "deepseek" },
    rules: [{ path: ".claude/rules/test.md", content: "Always test." }],
  });
  const text = blocks.join("\n");
  assert.match(text, /Primary working directory: \/tmp\/proj/);
  assert.match(text, /Current branch: feature\/x/);
  assert.match(text, /abc123 init/);
  assert.match(text, /task_create/);
  assert.match(text, /bash_background/);
  assert.match(text, /Explore:/);
  assert.match(text, /Today's date is 2026-12-20/);
  assert.match(text, /Co-Authored-By:/);
  assert.match(text, /Always test\./);
});

test("discoverRuleFiles walks .claude/rules recursively", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-claude-rules-"));
  try {
    mkdirSync(join(dir, ".claude", "rules", "sub"), { recursive: true });
    writeFileSync(join(dir, ".claude", "rules", "a.md"), "rule A");
    writeFileSync(join(dir, ".claude", "rules", "sub", "b.md"), "rule B");
    const rules = discoverRuleFiles(dir);
    assert.deepEqual(rules.map((r) => r.path), [".claude/rules/a.md", ".claude/rules/sub/b.md"]);
    assert.equal(rules[1].content, "rule B");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readGitSummary returns null outside git and summary inside a repo", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-claude-git-"));
  try {
    assert.equal(readGitSummary(dir), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("installReminders injects context once and registers resource paths", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-claude-rem-"));
  try {
    mkdirSync(join(dir, ".claude", "rules"), { recursive: true });
    mkdirSync(join(dir, ".claude", "skills"), { recursive: true });
    mkdirSync(join(dir, ".claude", "commands"), { recursive: true });
    writeFileSync(join(dir, ".claude", "rules", "r.md"), "RULE_MARKER");

    const handlers: Record<string, Function[]> = {};
    const fakePi: any = {
      on: (name: string, fn: Function) => {
        (handlers[name] ??= []).push(fn);
        return () => {};
      },
    };
    installReminders(fakePi);

    const ctx: any = { cwd: dir, model: { name: "m", id: "m1", provider: "p" } };
    for (const fn of handlers.session_start ?? []) await fn({}, ctx);

    const resources = await handlers.resources_discover[0]({}, ctx);
    assert.deepEqual(resources.skillPaths, [join(dir, ".claude", "skills")]);
    assert.deepEqual(resources.promptPaths, [join(dir, ".claude", "commands")]);

    const event: any = { systemPromptOptions: { sections: {} } };
    await handlers.before_agent_start[0](event, ctx);
    const first = event.systemPromptOptions.sections.claude_context;
    assert.match(first, /RULE_MARKER/);
    assert.match(first, /Today's date is/);

    event.systemPromptOptions.sections = {};
    await handlers.before_agent_start[0](event, ctx);
    assert.equal(event.systemPromptOptions.sections.claude_context, first);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("installReminders only lists deferred tools and agents that are registered", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-claude-rem-filter-"));
  try {
    const handlers: Record<string, Function[]> = {};
    const fakePi: any = {
      on: (name: string, fn: Function) => {
        (handlers[name] ??= []).push(fn);
        return () => {};
      },
      getAllTools: () => [{ name: "read" }, { name: "tool_search" }, { name: "task_create" }],
    };
    installReminders(fakePi);
    const ctx: any = { cwd: dir, model: { name: "m", id: "m1", provider: "p" } };
    await handlers.session_start[0]({}, ctx);
    const event: any = { systemPromptOptions: { sections: {} } };
    await handlers.before_agent_start[0](event, ctx);
    const text = event.systemPromptOptions.sections.claude_context;
    assert.match(text, /task_create/);
    assert.doesNotMatch(text, /bash_background/);
    assert.doesNotMatch(text, /Available agent types/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("installReminders lists unified subagent profiles when the subagent tool is registered", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-claude-rem-subagent-"));
  try {
    const handlers: Record<string, Function[]> = {};
    const fakePi: any = {
      on: (name: string, fn: Function) => {
        (handlers[name] ??= []).push(fn);
        return () => {};
      },
      getAllTools: () => [{ name: "read" }, { name: "subagent" }, { name: "subagents_list" }],
    };
    installReminders(fakePi);
    const ctx: any = { cwd: dir, model: { name: "m", id: "m1", provider: "p" } };
    await handlers.session_start[0]({}, ctx);
    const event: any = { systemPromptOptions: { sections: {} } };
    await handlers.before_agent_start[0](event, ctx);
    const text = event.systemPromptOptions.sections.claude_context;
    assert.match(text, /Available agent types for the subagent tool/);
    for (const name of ["Explore", "Plan", "general-purpose", "fork"]) {
      assert.ok(text.includes(`- ${name}:`), `missing profile ${name}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
