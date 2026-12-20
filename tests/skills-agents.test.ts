import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installSkills, resolveSkillContent } from "../src/skills.ts";
import { AGENT_PROFILES, buildAgentArgs, getAgentProfile, modelSpec, truncateAgentOutput } from "../src/agents-core.ts";
import { installAgents } from "../src/agents.ts";
import { installBackgroundBash, runBackgroundCommand } from "../src/background-bash.ts";
import { installDeferredTools } from "../src/deferred.ts";

function fakePi() {
  const handlers: Record<string, Function[]> = {};
  const tools = new Map<string, any>();
  const messages: any[] = [];
  const pi: any = {
    on: (name: string, fn: Function) => {
      (handlers[name] ??= []).push(fn);
      return () => {};
    },
    registerTool: (def: any) => tools.set(def.name, def),
    registerCommand: () => {},
    appendEntry: () => {},
    sendMessage: (msg: any, options: any) => messages.push({ msg, options }),
  };
  return { pi, handlers, tools, messages };
}

test("skill tool resolves SKILL.md by name and appends args", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-claude-skill-"));
  try {
    const filePath = join(dir, "SKILL.md");
    writeFileSync(filePath, "---\nname: demo\ndescription: Demo skill\n---\n\n# Demo\nDo the thing.");
    const f = fakePi();
    installSkills(f.pi);
    const event: any = {
      systemPromptOptions: {
        skills: [{ name: "demo", description: "Demo skill", filePath, baseDir: dir }],
      },
    };
    await f.handlers.before_agent_start[0](event);
    const result = await f.tools.get("skill").execute("1", { skill: "demo", args: "focus" });
    assert.match(result.content[0].text, /# Demo/);
    assert.match(result.content[0].text, /Arguments for this skill invocation:\nfocus/);
    assert.match(result.content[0].text, new RegExp(dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.throws(() => resolveSkillContent([], "nope"), /Unknown skill/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("agent profiles and CLI args adapt to Pi", () => {
  const explore = getAgentProfile("Explore");
  assert.deepEqual(explore.tools, ["read", "grep", "find", "ls"]);
  assert.ok(AGENT_PROFILES["general-purpose"].tools.includes("edit"));
  assert.throws(() => getAgentProfile("missing"), /Unknown subagent_type/);

  const args = buildAgentArgs({
    profile: getAgentProfile("Explore"),
    prompt: "find auth",
    model: "opencode-go/deepseek-v4.1-flash",
    extensionEntry: "/pkg/src/index.ts",
  });
  const joined = args.join(" ");
  assert.ok(args.includes("--print"));
  assert.ok(args.includes("--no-session"));
  assert.ok(joined.includes("--tools read,grep,find,ls"));
  assert.ok(joined.includes("--append-system-prompt"));
  assert.ok(joined.includes("--model opencode-go/deepseek-v4.1-flash"));
  assert.equal(args.at(-1), "find auth");

  const forkArgs = buildAgentArgs({
    profile: getAgentProfile("fork"),
    prompt: "continue",
    sessionFile: "/tmp/session.jsonl",
  });
  assert.deepEqual(forkArgs.slice(0, 4), ["--print", "--fork", "/tmp/session.jsonl", "--tools"]);
  assert.throws(
    () => buildAgentArgs({ profile: getAgentProfile("fork"), prompt: "continue" }),
    /requires an active session file/,
  );
  assert.equal(modelSpec({ provider: "opencode-go", id: "deepseek-v4.1-flash" }), "opencode-go/deepseek-v4.1-flash");
  assert.equal(modelSpec(undefined), undefined);
  assert.equal(truncateAgentOutput("abcdef", 3), "abc\n\n[Output truncated at 3 characters; 3 more chars omitted]");
});

test("installAgents registers the agent tool and rejects unknown profile", async () => {
  const f = fakePi();
  installAgents(f.pi);
  const tool = f.tools.get("agent");
  assert.ok(tool);
  assert.equal(tool.exposure, undefined); // direct
  await assert.rejects(
    () => tool.execute("1", { description: "x", prompt: "y", subagent_type: "bogus" }, undefined, undefined, {}),
    /Unknown subagent_type/,
  );
});

test("runBackgroundCommand runs a command and captures output", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-claude-bg-"));
  try {
    const { done } = runBackgroundCommand("printf hello-bg", { cwd: dir, timeoutMs: 5000 });
    const result = await done;
    assert.equal(result.status, "completed");
    assert.equal(result.exitCode, 0);
    assert.match(result.output, /hello-bg/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runBackgroundCommand times out and kills the command", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-claude-bg-timeout-"));
  try {
    const { done } = runBackgroundCommand("sleep 30", { cwd: dir, timeoutMs: 200 });
    const result = await done;
    assert.equal(result.status, "timed_out");
    assert.ok(result.durationMs < 3000, `took ${result.durationMs}ms`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("bash_background returns immediately and sends notification on completion", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-claude-bg2-"));
  try {
    const f = fakePi();
    installBackgroundBash(f.pi);
    const tool = f.tools.get("bash_background");
    assert.equal(tool.exposure, "deferred");
    let resolveMsg: (v: any) => void;
    const gotMsg = new Promise<any>((r) => (resolveMsg = r));
    const originalSend = f.pi.sendMessage;
    f.pi.sendMessage = (msg: any, options: any) => {
      originalSend(msg, options);
      resolveMsg(msg);
    };
    const ctx: any = { cwd: dir };
    const started = await tool.execute("1", { command: "printf notif-ok", timeout: 5 }, undefined, undefined, ctx);
    assert.match(started.content[0].text, /Started background command/);
    const msg = await Promise.race([
      gotMsg,
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout waiting notification")), 5000)),
    ]);
    assert.match(msg.content, /<task-notification>/);
    assert.match(msg.content, /notif-ok/);
    assert.match(msg.content, /completed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("installDeferredTools activates tool_search when present", async () => {
  const handlers: Record<string, Function[]> = {};
  let active = ["read", "bash"];
  const pi: any = {
    on: (name: string, fn: Function) => {
      (handlers[name] ??= []).push(fn);
      return () => {};
    },
    getAllTools: () => [{ name: "tool_search" }, { name: "read" }],
    getActiveTools: () => [...active],
    setActiveTools: (names: string[]) => {
      active = [...names];
    },
  };
  installDeferredTools(pi);
  await handlers.session_start[0]({});
  assert.deepEqual(active, ["read", "bash", "tool_search"]);
  await handlers.before_agent_start[0]();
  assert.deepEqual(active, ["read", "bash", "tool_search"]);
});
