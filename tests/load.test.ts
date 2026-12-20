import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = fileURLToPath(new URL("..", import.meta.url));

test("package manifest references existing resources", () => {
  for (const rel of ["src/index.ts", "skills", "prompts", "resources/prompts/claude-system.md"]) {
    assert.ok(existsSync(join(root, rel)), `missing ${rel}`);
  }
});

test("pi loads the harness extension in an isolated agent dir", () => {
  const agent = mkdtempSync(join(tmpdir(), "pi-claude-load-"));
  try {
    const pi = process.env.PI_BIN || "pi";
    const res = spawnSync(pi, ["--agent-dir", agent, "-e", join(root, "src/index.ts"), "--help"], {
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.equal(res.status, 0, `pi --help failed: ${res.stderr}`);
    assert.match(res.stdout, /--claude-plan-auto-approve/);
    assert.doesNotMatch(res.stderr, /Failed to load extension|extension.*failed/i);
  } finally {
    rmSync(agent, { recursive: true, force: true });
  }
});
