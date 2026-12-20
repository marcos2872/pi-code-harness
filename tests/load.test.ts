import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = fileURLToPath(new URL("..", import.meta.url));

test("package manifest references existing resources", () => {
  for (const rel of [
    "src/index.ts",
    "skills",
    "prompts",
    "resources/prompts/pi-code-system.md",
    "pi/extensions/ask-user-question.ts",
    "pi/extensions/browser-relay.ts",
    "pi/extensions/guard.ts",
    "pi/extensions/quota.ts",
    "pi/extensions/web-fetch.ts",
    "pi/subagents/index.ts",
    "pi/subagents/subagent-done.ts",
    "pi/agents/Explore.md",
    "pi/agents/Plan.md",
    "pi/agents/general-purpose.md",
    "pi/agents/fork.md",
    "browser/package.json",
  ]) {
    assert.ok(existsSync(join(root, rel)), `missing ${rel}`);
  }
});

test("pi loads the harness package in an isolated agent dir", () => {
  const agent = mkdtempSync(join(tmpdir(), "pi-code-load-"));
  try {
    const pi = process.env.PI_BIN || "pi";
    const env = { ...process.env, NODE_V8_COVERAGE: "" };
    const res = spawnSync(pi, ["--agent-dir", agent, "-e", root, "--help"], {
      encoding: "utf8",
      timeout: 30_000,
      env,
    });
    assert.equal(res.status, 0, `pi --help failed: ${res.stderr}`);
    assert.match(res.stdout, /--pi-code-plan-auto-approve/);
    assert.doesNotMatch(res.stderr, /Failed to load extension|extension.*failed/i);
  } finally {
    rmSync(agent, { recursive: true, force: true });
  }
});
