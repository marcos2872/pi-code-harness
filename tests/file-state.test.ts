import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileStateTracker, normalizeToolPath } from "../src/file-state-core.ts";
import { installFileState } from "../src/file-state.ts";

test("normalizeToolPath strips @ and resolves relative to cwd", () => {
  assert.equal(normalizeToolPath("@src/a.ts", "/work"), "/work/src/a.ts");
  assert.equal(normalizeToolPath("/abs/a.ts", "/work"), "/abs/a.ts");
});

test("read-before-edit, staleness and new file writes", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-claude-fs-"));
  try {
    const file = join(dir, "a.txt");
    writeFileSync(file, "hello");
    const tracker = new FileStateTracker();
    assert.equal(tracker.checkEdit("a.txt", dir).ok, false);
    assert.equal(tracker.checkWrite("a.txt", dir).ok, false);
    tracker.recordRead("a.txt", dir);
    assert.equal(tracker.checkEdit("a.txt", dir).ok, true);
    writeFileSync(file, "changed");
    const stale = tracker.checkEdit("a.txt", dir);
    assert.equal(stale.ok, false);
    assert.match(!stale.ok ? stale.reason : "", /modified since it was last read/);
    assert.equal(tracker.checkWrite("new.txt", dir).ok, true);
    tracker.recordWrite("a.txt", dir);
    assert.equal(tracker.checkEdit("a.txt", dir).ok, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("snapshot and restore preserve file state", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-claude-fs2-"));
  try {
    const file = join(dir, "a.txt");
    writeFileSync(file, "v1");
    const tracker = new FileStateTracker();
    tracker.recordRead("a.txt", dir);
    const snap = tracker.snapshot();
    const other = new FileStateTracker();
    other.restore(snap);
    assert.equal(other.checkEdit("a.txt", dir).ok, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("installFileState blocks unread edit and allows after read result", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-claude-fs3-"));
  try {
    writeFileSync(join(dir, "a.txt"), "x");
    const handlers: Record<string, Function[]> = {};
    const entries: any[] = [];
    const fakePi: any = {
      on: (name: string, fn: Function) => {
        (handlers[name] ??= []).push(fn);
        return () => {};
      },
      appendEntry: (customType: string, data: any) => entries.push({ type: "custom", customType, data }),
    };
    installFileState(fakePi);
    const ctx: any = { cwd: dir, sessionManager: { getBranch: () => [] } };
    await handlers.session_start[0]({}, ctx);

    let blocked = await handlers.tool_call[0]({ toolName: "edit", input: { path: "a.txt" } }, ctx);
    assert.equal(blocked?.block, true);
    assert.match(blocked.reason, /has not been read/);

    await handlers.tool_result[0]({ toolName: "read", input: { path: "a.txt" }, isError: false }, ctx);
    assert.equal(entries.length, 1);
    blocked = await handlers.tool_call[0]({ toolName: "edit", input: { path: "a.txt" } }, ctx);
    assert.equal(blocked, undefined);

    await handlers.tool_result[0]({ toolName: "edit", input: { path: "a.txt" }, isError: false }, ctx);
    assert.equal(entries.length, 2);
    assert.equal(entries.at(-1).data.files[join(dir, "a.txt")].hash.length, 64);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
