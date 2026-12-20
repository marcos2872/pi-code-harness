import assert from "node:assert/strict";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  appendBranchSummary,
  copySessionFile,
  countSessionEntryLines,
  findLastAssistantMessage,
  getLeafId,
  getNewEntries,
  getSessionId,
  loadoutSidecarPath,
  mergeNewEntries,
  nameRegistryPath,
  readNameRegistry,
  readSubagentLoadout,
  registerName,
  resetSessionIndexCache,
  resolveNameInRegistry,
  resolveSessionFileById,
  resolveSessionFileByIdAsync,
  seedSubagentSessionFile,
  summarizeSessionStats,
  writeSubagentLoadout,
  type SessionEntry,
} from "./session.ts";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "subagents-session-"));
}

test("seedSubagentSessionFile lineage-only e fork filtram o conteúdo do pai", () => {
  const dir = tempDir();
  const parent = join(dir, "parent.jsonl");
  const header = { type: "session", version: 3, id: "parent-id", timestamp: "t0", cwd: "/p" };
  const assistant = { type: "message", id: "a1", message: { role: "assistant", content: [] } };
  const malformed = "{ linha quebrada";
  const user = { type: "message", id: "u1", message: { role: "user", content: [] } };
  const after = { type: "message", id: "a2", message: { role: "assistant", content: [] } };
  writeFileSync(
    parent,
    [JSON.stringify(header), JSON.stringify(assistant), malformed, JSON.stringify(user), JSON.stringify(after)].join("\n") + "\n",
    "utf8",
  );

  const lineage = join(dir, "nested", "lineage.jsonl");
  seedSubagentSessionFile({
    mode: "lineage-only",
    parentSessionFile: parent,
    childSessionFile: lineage,
    childCwd: "/child",
  });
  const lineageLines = readFileSync(lineage, "utf8").trim().split("\n");
  assert.equal(lineageLines.length, 1);
  const lineageHeader = JSON.parse(lineageLines[0]);
  assert.equal(lineageHeader.type, "session");
  assert.equal(lineageHeader.version, 3);
  assert.equal(lineageHeader.cwd, "/child");
  assert.equal(lineageHeader.parentSession, parent);
  assert.equal(typeof lineageHeader.id, "string");
  assert.ok(lineageHeader.id.length > 0);

  const fork = join(dir, "fork.jsonl");
  seedSubagentSessionFile({
    mode: "fork",
    parentSessionFile: parent,
    childSessionFile: fork,
    childCwd: "/child2",
  });
  const forkLines = readFileSync(fork, "utf8").trim().split("\n");
  assert.equal(forkLines.length, 3);
  assert.equal(JSON.parse(forkLines[0]).type, "session");
  assert.equal(JSON.parse(forkLines[1]).id, "a1");
  assert.equal(forkLines[2], malformed);

  // Pai sem mensagem de usuário: mantém todas as linhas não-session (inclui malformada no fim).
  const parentNoUser = join(dir, "parent-no-user.jsonl");
  writeFileSync(
    parentNoUser,
    [JSON.stringify(header), JSON.stringify(assistant), malformed].join("\n") + "\n",
    "utf8",
  );
  const fork2 = join(dir, "fork2.jsonl");
  seedSubagentSessionFile({
    mode: "fork",
    parentSessionFile: parentNoUser,
    childSessionFile: fork2,
    childCwd: "/child3",
  });
  const fork2Lines = readFileSync(fork2, "utf8").trim().split("\n");
  assert.equal(fork2Lines.length, 3);
  assert.equal(JSON.parse(fork2Lines[1]).id, "a1");
  assert.equal(fork2Lines[2], malformed);

  // Pai com malformada no meio antes de um user mais cedo.
  const parentMidBad = join(dir, "parent-mid-bad.jsonl");
  writeFileSync(
    parentMidBad,
    [JSON.stringify(header), JSON.stringify(user), "{bad", JSON.stringify(after), "{bad2"].join("\n") + "\n",
    "utf8",
  );
  const fork3 = join(dir, "fork3.jsonl");
  seedSubagentSessionFile({
    mode: "fork",
    parentSessionFile: parentMidBad,
    childSessionFile: fork3,
    childCwd: "/child4",
  });
  const fork3Lines = readFileSync(fork3, "utf8").trim().split("\n");
  assert.equal(fork3Lines.length, 1); // nada antes do user no índice 1 além do header removido

  rmSync(dir, { recursive: true, force: true });
});

test("loadout sidecar: write/read, ausente, inválido e falha best-effort", () => {
  const dir = tempDir();
  const sessionFile = join(dir, "s.jsonl");
  assert.equal(loadoutSidecarPath(sessionFile), `${sessionFile}.loadout.json`);

  assert.equal(readSubagentLoadout(sessionFile), null);

  const loadout = {
    agent: "worker",
    toolAllowlist: "read,bash",
    model: "p/m",
    thinking: "high",
    systemPromptMode: "append" as const,
    identity: "id",
    spawnable: ["scout"],
    autoExit: true,
    cwd: "/work",
    agentDir: "/agent",
  };
  writeSubagentLoadout(sessionFile, loadout);
  assert.deepEqual(readSubagentLoadout(sessionFile), loadout);

  writeFileSync(loadoutSidecarPath(sessionFile), "{ nope", "utf8");
  assert.equal(readSubagentLoadout(sessionFile), null);

  writeFileSync(loadoutSidecarPath(sessionFile), "null", "utf8");
  assert.equal(readSubagentLoadout(sessionFile), null);

  // Diretório inexistente: writeFileSync falha mas é engolido.
  const missingDir = join(dir, "nao-existe", "s.jsonl");
  assert.doesNotThrow(() => writeSubagentLoadout(missingDir, loadout));
  assert.equal(readSubagentLoadout(missingDir), null);

  rmSync(dir, { recursive: true, force: true });
});

test("name registry: registrar, sobrescrever, resolver e casos inválidos", () => {
  const dir = tempDir();
  const artifactDir = join(dir, "artifacts");
  assert.equal(nameRegistryPath(artifactDir), join(artifactDir, "subagent-registry.json"));
  assert.deepEqual(readNameRegistry(artifactDir), {});

  registerName(artifactDir, "worker", { sessionFile: "/tmp/a.jsonl", sessionId: "id-a" });
  assert.deepEqual(readNameRegistry(artifactDir), {
    worker: { sessionFile: "/tmp/a.jsonl", sessionId: "id-a" },
  });
  assert.deepEqual(resolveNameInRegistry(artifactDir, "worker"), {
    sessionFile: "/tmp/a.jsonl",
    sessionId: "id-a",
  });
  assert.equal(resolveNameInRegistry(artifactDir, "missing"), null);

  registerName(artifactDir, "worker", { sessionFile: "/tmp/b.jsonl", sessionId: null });
  assert.equal(resolveNameInRegistry(artifactDir, "worker")?.sessionFile, "/tmp/b.jsonl");

  // Registry corrompido ou formato inválido
  writeFileSync(nameRegistryPath(artifactDir), "{ nope", "utf8");
  assert.deepEqual(readNameRegistry(artifactDir), {});
  writeFileSync(nameRegistryPath(artifactDir), JSON.stringify(["array"]), "utf8");
  assert.deepEqual(readNameRegistry(artifactDir), {});
  writeFileSync(nameRegistryPath(artifactDir), JSON.stringify({ bad: { sessionFile: 42 } }), "utf8");
  assert.equal(resolveNameInRegistry(artifactDir, "bad"), null);

  // Falha de registro (artifactDir é arquivo) é engolida.
  const blocker = join(dir, "blocker");
  writeFileSync(blocker, "x", "utf8");
  assert.doesNotThrow(() => registerName(blocker, "x", { sessionFile: "/tmp/x", sessionId: null }));

  rmSync(dir, { recursive: true, force: true });
});

test("getLeafId, getSessionId e leitura de header", () => {
  const dir = tempDir();
  const file = join(dir, "session.jsonl");
  const header = { type: "session", version: 3, id: "hdr-id" };
  const e1 = { type: "message", id: "m1" };
  const e2 = { type: "message", id: "m2" };
  writeFileSync(file, [JSON.stringify(header), JSON.stringify(e1), JSON.stringify(e2)].join("\n") + "\n", "utf8");

  assert.equal(getLeafId(file), "m2");
  assert.equal(getSessionId(file), "hdr-id");
  assert.equal(getSessionId(join(dir, "missing.jsonl")), null);

  // Arquivo vazio
  const empty = join(dir, "empty.jsonl");
  writeFileSync(empty, "", "utf8");
  assert.equal(getLeafId(empty), null);
  assert.equal(getSessionId(empty), null);

  // Header não-session
  const other = join(dir, "other.jsonl");
  writeFileSync(other, JSON.stringify({ type: "message", id: "x" }) + "\n", "utf8");
  assert.equal(getSessionId(other), null);

  // Header JSON inválido
  const broken = join(dir, "broken.jsonl");
  writeFileSync(broken, "{ not json\n", "utf8");
  assert.equal(getSessionId(broken), null);

  // Primeira linha maior que o limite de leitura sem newline
  const huge = join(dir, "huge.jsonl");
  writeFileSync(huge, JSON.stringify({ type: "session", id: "x".repeat(70_000) }), "utf8");
  assert.equal(getSessionId(huge), null);

  // Entrada malformada faz getLeafId lançar
  const badEntries = join(dir, "bad-entries.jsonl");
  writeFileSync(badEntries, "{ nope\n", "utf8");
  assert.throws(() => getLeafId(badEntries));

  rmSync(dir, { recursive: true, force: true });
});

test("resolveSessionFileById: índice, match exato, prefixo mais recente, cache e async", async () => {
  const root = tempDir();
  const reset = () => resetSessionIndexCache();
  try {
    reset();
    assert.equal(resolveSessionFileById("abc", join(root, "nao-existe")), null);
    assert.equal(resolveSessionFileById("", root), null);

    const dirA = join(root, "cwdA");
    const dirB = join(root, "cwdB");
    mkdirSync(dirA, { recursive: true });
    mkdirSync(dirB, { recursive: true });
    const fileA = join(dirA, "a.jsonl");
    const fileB = join(dirB, "b.jsonl");
    writeFileSync(fileA, JSON.stringify({ type: "session", id: "exact-1" }) + "\n", "utf8");
    writeFileSync(fileB, JSON.stringify({ type: "session", id: "exact-2" }) + "\n", "utf8");
    // Filho sem header id e arquivo não-jsonl são ignorados.
    writeFileSync(join(dirA, "no-id.jsonl"), JSON.stringify({ type: "message", id: "x" }) + "\n", "utf8");
    writeFileSync(join(dirA, "ignored.txt"), "x", "utf8");
    utimesSync(fileA, new Date(1_000_000), new Date(1_000_000));
    utimesSync(fileB, new Date(2_000_000), new Date(2_000_000));

    assert.equal(resolveSessionFileById("exact-1", root), fileA);
    assert.equal(resolveSessionFileById("exact-2", root), fileB);
    // Prefixo: mais recente vence (fileB)
    assert.equal(resolveSessionFileById("exact-", root), fileB);
    // Sem match
    assert.equal(resolveSessionFileById("zzz", root), null);

    // Async encontra o mesmo arquivo
    assert.equal(await resolveSessionFileByIdAsync("exact-1", root), fileA);
    assert.equal(await resolveSessionFileByIdAsync("exact-", root), fileB);
    assert.equal(await resolveSessionFileByIdAsync("zzz", root), null);
    assert.equal(await resolveSessionFileByIdAsync("", root), null);
    assert.equal(await resolveSessionFileByIdAsync("x", join(root, "nao-existe")), null);

    // Novo diretório de topo: topSig muda, indexação incremental acha o novo arquivo.
    const dirC = join(root, "cwdC");
    mkdirSync(dirC, { recursive: true });
    const fileC = join(dirC, "c.jsonl");
    writeFileSync(fileC, JSON.stringify({ type: "session", id: "exact-3" }) + "\n", "utf8");
    utimesSync(fileC, new Date(3_000_000), new Date(3_000_000));
    assert.equal(resolveSessionFileById("exact-3", root), fileC);
    assert.equal(resolveSessionFileById("exact-", root), fileC);

    // Novo arquivo em diretório já existente (topSig inalterado, indexDir acha).
    const fileD = join(dirA, "d.jsonl");
    writeFileSync(fileD, JSON.stringify({ type: "session", id: "exact-4" }) + "\n", "utf8");
    utimesSync(fileD, new Date(4_000_000), new Date(4_000_000));
    assert.equal(resolveSessionFileById("exact-4", root), fileD);
    assert.equal(resolveSessionFileById("exact-", root), fileD);

    // Arquivo do índice removido: não é mais retornado.
    rmSync(fileD);
    assert.equal(resolveSessionFileById("exact-4", root), null);

    // Caminho do arquivo existente mas header mudou com mtime maior: reindexa.
    writeFileSync(fileA, JSON.stringify({ type: "session", id: "renamed-1" }) + "\n", "utf8");
    utimesSync(fileA, new Date(5_000_000), new Date(5_000_000));
    assert.equal(resolveSessionFileById("renamed-1", root), fileA);

    reset();
    assert.equal(resolveSessionFileById("exact-2", root), fileB);
  } finally {
    reset();
    rmSync(root, { recursive: true, force: true });
  }
});

test("countSessionEntryLines e getNewEntries", () => {
  const dir = tempDir();
  const file = join(dir, "entries.jsonl");
  writeFileSync(
    file,
    [
      JSON.stringify({ type: "session", id: "s1" }),
      "",
      "   ",
      JSON.stringify({ type: "message", id: "e1" }),
      JSON.stringify({ type: "message", id: "e2" }),
    ].join("\n") + "\n",
    "utf8",
  );
  assert.equal(countSessionEntryLines(file), 3);
  assert.equal(countSessionEntryLines(join(dir, "missing.jsonl")), 0);

  const all = getNewEntries(file, 0);
  assert.equal(all.length, 3);
  assert.equal(all[0].type, "session");
  const after1 = getNewEntries(file, 1);
  assert.equal(after1.length, 2);
  assert.equal(after1[0].id, "e1");
  assert.deepEqual(getNewEntries(file, 10), []);

  rmSync(dir, { recursive: true, force: true });
});

test("findLastAssistantMessage: texto, múltiplos blocos, erro e ausência", () => {
  const entries = (
    arr: Array<{ type: string; id?: string; message?: any }>,
  ) => arr.map((e, i) => ({ ...e, id: e.id ?? `e${i}` })) as unknown as SessionEntry[];

  assert.equal(findLastAssistantMessage([]), null);
  assert.equal(
    findLastAssistantMessage(
      entries([
        { type: "message", message: { role: "user", content: [{ type: "text", text: "oi" }] } },
        { type: "other" },
      ]),
    ),
    null,
  );

  assert.equal(
    findLastAssistantMessage(
      entries([
        {
          type: "message",
          message: {
            role: "assistant",
            content: [
              { type: "thinking", text: "ignorad" },
              { type: "text", text: "  " },
              { type: "text", text: "primeiro" },
              { type: "text", text: "segundo" },
            ],
          },
        },
      ]),
    ),
    "primeiro\nsegundo",
  );

  assert.equal(
    findLastAssistantMessage(
      entries([
        {
          type: "message",
          message: { role: "assistant", content: [{ type: "text", text: "antigo" }] },
        },
        { type: "message", message: { role: "user", content: [] } },
        {
          type: "message",
          message: {
            role: "assistant",
            stopReason: "error",
            errorMessage: "  taxa excedida  ",
            content: [],
          },
        },
      ]),
    ),
    "Subagent error: taxa excedida",
  );

  // Error sem errorMessage cai para o turno anterior com texto
  assert.equal(
    findLastAssistantMessage(
      entries([
        {
          type: "message",
          message: { role: "assistant", content: [{ type: "text", text: "anterior" }] },
        },
        {
          type: "message",
          message: { role: "assistant", stopReason: "error", errorMessage: "   ", content: [] },
        },
      ]),
    ),
    "anterior",
  );

  // Sem texto e sem erro -> null
  assert.equal(
    findLastAssistantMessage(
      entries([
        {
          type: "message",
          message: { role: "assistant", stopReason: "stop", content: [{ type: "toolCall" }] },
        },
      ]),
    ),
    null,
  );
});

test("appendBranchSummary, copySessionFile e mergeNewEntries", () => {
  const dir = tempDir();
  const sessionFile = join(dir, "s.jsonl");
  writeFileSync(sessionFile, JSON.stringify({ type: "session", id: "s" }) + "\n", "utf8");

  const id1 = appendBranchSummary(sessionFile, "branch-1", null, "resumo 1");
  assert.match(id1, /^[0-9a-f]{8}$/);
  const lines1 = readFileSync(sessionFile, "utf8").trim().split("\n");
  const appended1 = JSON.parse(lines1[lines1.length - 1]);
  assert.equal(appended1.type, "branch_summary");
  assert.equal(appended1.id, id1);
  assert.equal(appended1.parentId, "branch-1");
  assert.equal(appended1.fromId, "branch-1");
  assert.equal(appended1.summary, "resumo 1");
  assert.equal(typeof appended1.timestamp, "string");

  const id2 = appendBranchSummary(sessionFile, "branch-2", "from-2", "resumo 2");
  const lines2 = readFileSync(sessionFile, "utf8").trim().split("\n");
  const appended2 = JSON.parse(lines2[lines2.length - 1]);
  assert.notEqual(id2, id1);
  assert.equal(appended2.fromId, "from-2");

  const destDir = join(dir, "copy");
  mkdirSync(destDir);
  const copied = copySessionFile(sessionFile, destDir);
  assert.equal(copied.startsWith(destDir), true);
  assert.match(copied, /subagent-[0-9a-f]{8}\.jsonl$/);
  assert.equal(readFileSync(copied, "utf8"), readFileSync(sessionFile, "utf8"));

  const source = join(dir, "source.jsonl");
  const target = join(dir, "target.jsonl");
  writeFileSync(
    source,
    [
      JSON.stringify({ type: "session", id: "base" }),
      JSON.stringify({ type: "message", id: "m1" }),
      JSON.stringify({ type: "message", id: "m2" }),
    ].join("\n") + "\n",
    "utf8",
  );
  writeFileSync(target, JSON.stringify({ type: "session", id: "base" }) + "\n", "utf8");
  const merged = mergeNewEntries(source, target, 1);
  assert.equal(merged.length, 2);
  assert.deepEqual(merged.map((e) => e.id), ["m1", "m2"]);
  const targetLines = readFileSync(target, "utf8").trim().split("\n");
  assert.equal(targetLines.length, 3);
  assert.equal(JSON.parse(targetLines[2]).id, "m2");

  // merge sem novidades
  assert.deepEqual(mergeNewEntries(source, target, 3), []);

  rmSync(dir, { recursive: true, force: true });
});

test("summarizeSessionStats agrega tokens, custo, ferramentas e contexto", () => {
  const dir = tempDir();
  assert.equal(summarizeSessionStats(join(dir, "missing.jsonl")), null);

  const broken = join(dir, "broken.jsonl");
  writeFileSync(broken, "{ nope\n", "utf8");
  assert.equal(summarizeSessionStats(broken), null);

  const file = join(dir, "stats.jsonl");
  const lines = [
    JSON.stringify({ type: "model_change", modelId: 42 }),
    JSON.stringify({ type: "model_change", modelId: "provider/model-change" }),
    JSON.stringify({ type: "message", message: { role: "user", content: [] } }),
    JSON.stringify({
      type: "message",
      message: {
        role: "assistant",
        model: "provider/model-a",
        content: [{ type: "toolCall" }, { type: "text", text: "ok" }],
        usage: {
          input: 10,
          output: 5,
          cacheRead: 3,
          cacheWrite: 2,
          totalTokens: 100,
          cost: { total: 0.25 },
        },
      },
    }),
    "",
    JSON.stringify({
      type: "message",
      message: {
        role: "assistant",
        model: "",
        content: [{ type: "toolCall" }],
        usage: {
          input: "bad",
          output: Number.NaN,
          cacheRead: null,
          cacheWrite: undefined,
          totalTokens: 0,
          cost: { total: "bad" },
        },
      },
    }),
    JSON.stringify({ type: "message", message: { role: "assistant", content: [] } }),
  ];
  writeFileSync(file, lines.join("\n") + "\n", "utf8");

  const stats = summarizeSessionStats(file);
  assert.deepEqual(stats, {
    model: "provider/model-a",
    toolCount: 2,
    inputTokens: 10,
    outputTokens: 5,
    cacheReadTokens: 3,
    cacheWriteTokens: 2,
    contextTokens: 100,
    cost: 0.25,
  });

  // Modelo vindo só de model_change e usage ausente
  const onlyChange = join(dir, "only-change.jsonl");
  writeFileSync(
    onlyChange,
    [
      JSON.stringify({ type: "model_change", modelId: "p/m" }),
      JSON.stringify({ type: "message", message: { role: "assistant", content: [], usage: { totalTokens: 7 } } }),
    ].join("\n") + "\n",
    "utf8",
  );
  assert.deepEqual(summarizeSessionStats(onlyChange), {
    model: "p/m",
    toolCount: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    contextTokens: 7,
    cost: 0,
  });

  rmSync(dir, { recursive: true, force: true });
});
