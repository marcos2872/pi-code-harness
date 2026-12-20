import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const agentsDir = join(root, "pi", "agents");

function parseAgent(file: string) {
  const raw = readFileSync(join(agentsDir, file), "utf8");
  const match = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  assert.ok(match, `${file} must have frontmatter and a body`);
  const fields: Record<string, string> = {};
  for (const line of match[1].split("\n")) {
    const pair = line.match(/^([a-z_-]+):\s*(.+)$/);
    if (pair) fields[pair[1]] = pair[2].trim();
  }
  return { fields, body: match[2].trim(), raw };
}

test("unified bundled agent profiles exist with expected names", () => {
  for (const [file, name] of [
    ["Explore.md", "Explore"],
    ["Plan.md", "Plan"],
    ["general-purpose.md", "general-purpose"],
    ["fork.md", "fork"],
  ]) {
    const { fields, body } = parseAgent(file);
    assert.equal(fields.name, name);
    assert.ok(fields.description, `${name} needs a description`);
    assert.equal(fields["system-prompt"], "append", `${name} should append its instructions`);
    assert.equal(fields["auto-exit"], "true", `${name} should exit when its turn ends`);
    assert.equal(fields.model, undefined, `${name} should inherit the session's model configuration`);
    assert.ok(body.length > 100, `${name} prompt body should be substantive`);
  }
});

test("Explore and Plan profiles are read-only", () => {
  for (const file of ["Explore.md", "Plan.md"]) {
    const { fields } = parseAgent(file);
    const tools = fields.tools.split(",").map((tool) => tool.trim());
    assert.deepEqual(tools, ["read", "grep", "find", "ls", "web_search"], `${file} tools`);
    assert.ok(!tools.includes("edit"));
    assert.ok(!tools.includes("write"));
    assert.ok(!tools.includes("bash"));
    assert.equal(fields.subagent_agents, undefined);
  }
});

test("general-purpose can delegate to read-only agents; fork inherits context", () => {
  const general = parseAgent("general-purpose.md");
  assert.ok(general.fields.tools.split(",").map((t) => t.trim()).includes("edit"));
  assert.ok(general.fields.tools.split(",").map((t) => t.trim()).includes("bash"));
  assert.ok(general.fields.tools.split(",").map((t) => t.trim()).includes("web_search"));
  assert.deepEqual(
    general.fields.subagent_agents.split(",").map((a) => a.trim()),
    ["Explore", "Plan"],
  );
  assert.match(general.body, /ask_question/);
  assert.match(general.body, /Explore/);

  const fork = parseAgent("fork.md");
  assert.equal(fork.fields["session-mode"], "fork");
  assert.match(fork.body, /inherit/i);
  assert.ok(fork.fields.tools.split(",").map((t) => t.trim()).includes("web_search"));
  assert.ok(!fork.fields.subagent_agents, "fork does not re-delegate");
});

test("bundled profiles are listed in the built prompt manual", () => {
  const prompt = readFileSync(join(root, "resources", "prompts", "pi-code-system.md"), "utf8");
  for (const name of ["Explore", "Plan", "general-purpose", "fork"]) {
    assert.ok(prompt.includes(`\`${name}\``), `prompt manual should mention ${name}`);
  }
  assert.ok(prompt.includes("### subagent"));
  assert.ok(!prompt.includes("### agent\n"));
});
