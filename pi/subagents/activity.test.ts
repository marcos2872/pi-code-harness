import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  createSubagentActivityRecorder,
  getSubagentActivityFile,
  readSubagentActivityFile,
  writeSubagentActivityFile,
  type SubagentActivityState,
} from "./activity.ts";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "subagents-activity-"));
}

function validActivity(overrides: Partial<SubagentActivityState> = {}): SubagentActivityState {
  return {
    version: 1,
    runningChildId: "child-1",
    createdAt: 1000,
    updatedAt: 1001,
    sequence: 2,
    latestEvent: "agent_start",
    phase: "active",
    agentActive: true,
    turnActive: false,
    providerActive: false,
    toolActive: false,
    ...overrides,
  };
}

test("getSubagentActivityFile monta o caminho no diretório de artefatos", () => {
  assert.equal(getSubagentActivityFile("/tmp/art", "abc"), "/tmp/art/subagent-activity/abc.json");
});

test("readSubagentActivityFile: ausente, JSON inválido e campo obrigatório inválido", () => {
  const dir = tempDir();
  const file = join(dir, "activity.json");

  assert.deepEqual(readSubagentActivityFile(file, "child-1"), { ok: false, reason: "missing" });

  writeFileSync(file, "{ nope", "utf8");
  const badJson = readSubagentActivityFile(file, "child-1");
  assert.equal(badJson.ok, false);
  assert.equal(!badJson.ok && badJson.reason, "invalid");
  assert.ok(!badJson.ok && badJson.error && badJson.error.length > 0);

  writeFileSync(file, JSON.stringify(validActivity()), "utf8");
  const ok = readSubagentActivityFile(file, "child-1");
  assert.equal(ok.ok, true);
  assert.equal(ok.ok && ok.activity.sequence, 2);

  const wrongId = readSubagentActivityFile(file, "other");
  assert.deepEqual(wrongId, { ok: false, reason: "wrong-id" });
});

test("readSubagentActivityFile: valida todos os campos e limites", () => {
  const dir = tempDir();
  const file = join(dir, "activity.json");
  const expectInvalid = (value: unknown, pattern?: RegExp) => {
    writeFileSync(file, JSON.stringify(value), "utf8");
    const result = readSubagentActivityFile(file, "child-1");
    assert.equal(result.ok, false, JSON.stringify(value));
    assert.equal(!result.ok && result.reason, "invalid");
    if (pattern) {
      assert.match(!result.ok ? result.error ?? "" : "", pattern);
    }
  };

  expectInvalid(null, /object/);
  expectInvalid([], /object/);
  expectInvalid("text", /object/);
  expectInvalid({ ...validActivity(), version: 2 }, /version/);
  expectInvalid({ ...validActivity(), runningChildId: 42 }, /runningChildId/);
  expectInvalid({ ...validActivity(), latestEvent: "bogus" }, /latestEvent/);
  expectInvalid({ ...validActivity(), latestEvent: 3 }, /latestEvent/);
  expectInvalid({ ...validActivity(), phase: "bogus" }, /phase/);
  expectInvalid({ ...validActivity(), activeScope: "bogus" }, /activeScope/);
  expectInvalid({ ...validActivity(), activeScope: 7 }, /activeScope/);
  expectInvalid({ ...validActivity(), createdAt: Number.NaN }, /createdAt/);
  expectInvalid({ ...validActivity(), updatedAt: Number.POSITIVE_INFINITY }, /updatedAt/);
  expectInvalid({ ...validActivity(), sequence: 1.5 }, /sequence/);
  expectInvalid({ ...validActivity(), agentActive: "yes" }, /agentActive/);
  expectInvalid({ ...validActivity(), turnActive: 1 }, /turnActive/);
  expectInvalid({ ...validActivity(), providerActive: null }, /providerActive/);
  expectInvalid({ ...validActivity(), toolActive: 0 }, /toolActive/);
  const expectInvalidRaw = (raw: string, pattern?: RegExp) => {
    writeFileSync(file, raw, "utf8");
    const result = readSubagentActivityFile(file, "child-1");
    assert.equal(result.ok, false, raw);
    assert.equal(!result.ok && result.reason, "invalid");
    if (pattern) assert.match(!result.ok ? result.error ?? "" : "", pattern);
  };
  const base = JSON.stringify(validActivity());
  expectInvalidRaw(base.replace(/}$/, ',"activeSince":1e999}'), /activeSince/);
  expectInvalid({ ...validActivity(), waitingSince: "x" }, /waitingSince/);
  expectInvalidRaw(base.replace(/}$/, ',"waitingSince":1e999}'), /waitingSince/);
  expectInvalid({ ...validActivity(), turnIndex: 1.2 }, /turnIndex/);
  expectInvalidRaw(base.replace(/}$/, ',"toolStartedAt":1e999}'), /toolStartedAt/);
  expectInvalid({ ...validActivity(), toolEndedAt: "now" }, /toolEndedAt/);
  expectInvalidRaw(base.replace(/}$/, ',"toolEndedAt":1e999}'), /toolEndedAt/);
  expectInvalid({ ...validActivity(), messageEventType: 12 }, /messageEventType/);
  expectInvalid({ ...validActivity(), toolCallId: "a\nb" }, /newlines/);
  expectInvalid({ ...validActivity(), toolName: "x".repeat(201) }, /too long/);

  // Campos opcionais presentes e válidos
  writeFileSync(
    file,
    JSON.stringify(
      validActivity({
        activeScope: "tool",
        activeSince: 1002,
        waitingSince: 1003,
        turnIndex: 4,
        toolStartedAt: 1004,
        toolEndedAt: 1005,
        messageEventType: "delta",
        toolCallId: "call-1",
        toolName: "read",
      }),
    ),
    "utf8",
  );
  const valid = readSubagentActivityFile(file, "child-1");
  assert.equal(valid.ok, true);
  assert.equal(valid.ok && valid.activity.toolName, "read");
});

test("writeSubagentActivityFile grava de forma atômica e limpa temp em falha", () => {
  const dir = tempDir();
  const file = join(dir, "nested", "activity.json");
  const activity = validActivity({ phase: "waiting", latestEvent: "ask_question" });

  writeSubagentActivityFile(file, activity);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), activity);

  // Destino é um diretório: rename falha, o temp deve ser removido e o erro propagado.
  const targetDir = join(dir, "dest-dir");
  mkdirSync(targetDir);
  assert.throws(() => writeSubagentActivityFile(targetDir, validActivity()));
  assert.equal(existsSync(targetDir), true);
  rmSync(dir, { recursive: true, force: true });
});

test("createSubagentActivityRecorder sem id/arquivo vira no-op", () => {
  const dir = tempDir();
  const noop = createSubagentActivityRecorder({});
  noop.sessionStart();
  noop.input();
  noop.beforeAgentStart();
  noop.agentStart();
  noop.agentEndWaiting();
  noop.agentEndDone();
  noop.turnStart(1);
  noop.turnEnd(1);
  noop.beforeProviderRequest();
  noop.afterProviderResponse();
  noop.messageUpdate("delta");
  noop.toolExecutionStart("c", "read");
  noop.toolCall("c", "read");
  noop.toolExecutionUpdate("c", "read");
  noop.toolResult("c", "read");
  noop.toolExecutionEnd("c", "read");
  noop.askQuestion();
  noop.sessionShutdown("quit");

  const blank = createSubagentActivityRecorder({
    runningChildId: "   ",
    activityFile: "   ",
  });
  blank.sessionStart();
  assert.equal(existsSync(join(dir, "activity.json")), false);
  rmSync(dir, { recursive: true, force: true });
});

test("createSubagentActivityRecorder cobre o ciclo completo de eventos e escopos", () => {
  const dir = tempDir();
  const file = join(dir, "activity.json");
  let now = 1_000_000;
  const recorder = createSubagentActivityRecorder({
    runningChildId: " child-1 ",
    activityFile: ` ${file} `,
    now: () => now,
  });
  const read = () => {
    const result = readSubagentActivityFile(file, "child-1");
    assert.equal(result.ok, true);
    return result.ok ? result.activity : (null as never);
  };

  recorder.sessionStart();
  assert.equal(read().phase, "starting");
  assert.equal(read().latestEvent, "session_start");

  now += 10;
  recorder.input();
  assert.equal(read().latestEvent, "input");

  now += 10;
  recorder.beforeAgentStart();
  let state = read();
  assert.equal(state.phase, "active");
  assert.equal(state.activeScope, "agent");
  assert.equal(state.activeSince, now);
  assert.equal(state.agentActive, true);

  now += 10;
  recorder.agentStart();
  assert.equal(read().latestEvent, "agent_start");

  now += 10;
  recorder.turnStart(2);
  state = read();
  assert.equal(state.turnActive, true);
  assert.equal(state.activeScope, "turn");
  assert.equal(state.turnIndex, 2);

  now += 10;
  recorder.turnStart();
  assert.equal(read().turnIndex, 2);

  now += 10;
  recorder.beforeProviderRequest();
  state = read();
  assert.equal(state.providerActive, true);
  assert.equal(state.activeScope, "provider");
  assert.equal(state.activeSince, now);

  now += 10;
  recorder.afterProviderResponse();
  state = read();
  assert.equal(state.providerActive, false);
  assert.equal(state.activeScope, "turn");

  now += 10;
  recorder.toolExecutionStart("call-1", "read");
  state = read();
  assert.equal(state.toolActive, true);
  assert.equal(state.activeScope, "tool");
  assert.equal(state.toolCallId, "call-1");
  assert.equal(state.toolName, "read");
  assert.equal(state.toolStartedAt, now);

  now += 10;
  recorder.toolCall("call-2", "grep");
  state = read();
  assert.equal(state.toolCallId, "call-2");
  assert.equal(state.toolName, "grep");

  now += 10;
  recorder.toolCall();
  state = read();
  assert.equal(state.toolCallId, "call-2");
  assert.equal(state.toolName, "grep");

  now += 10;
  recorder.toolResult("call-3", "bash");
  state = read();
  assert.equal(state.latestEvent, "tool_result");
  assert.equal(state.toolCallId, "call-3");
  assert.equal(state.toolName, "bash");

  now += 10;
  recorder.toolResult();
  assert.equal(read().toolCallId, "call-3");

  now += 10;
  recorder.toolExecutionEnd("call-4", "edit");
  state = read();
  assert.equal(state.toolActive, false);
  assert.equal(state.toolCallId, "call-4");
  assert.equal(state.toolName, "edit");
  assert.equal(state.toolEndedAt, now);
  assert.equal(state.activeScope, "turn");

  now += 10;
  recorder.toolExecutionEnd();
  assert.equal(read().toolCallId, "call-4");

  now += 10;
  recorder.turnEnd(3);
  state = read();
  assert.equal(state.turnActive, false);
  assert.equal(state.providerActive, false);
  assert.equal(state.toolActive, false);
  assert.equal(state.turnIndex, 3);
  assert.equal(state.activeScope, "agent");
  assert.equal(state.phase, "active");

  now += 10;
  recorder.turnEnd();
  assert.equal(read().turnIndex, 3);

  now += 10;
  recorder.agentEndWaiting();
  state = read();
  assert.equal(state.phase, "waiting");
  assert.equal(state.waitingSince, now);
  assert.equal(state.agentActive, false);

  now += 10;
  recorder.input();
  state = read();
  assert.equal(state.phase, "waiting");

  now += 10;
  recorder.askQuestion();
  state = read();
  assert.equal(state.phase, "waiting");
  assert.equal(state.waitingSince, now);

  now += 10;
  recorder.agentStart();
  assert.equal(read().phase, "active");

  now += 10;
  recorder.beforeAgentStart();
  assert.equal(read().activeScope, "agent");

  now += 10;
  recorder.agentEndDone();
  state = read();
  assert.equal(state.phase, "done");
  assert.equal(state.latestEvent, "agent_end");

  // Desabilitado depois de done: eventos não alteram mais o arquivo.
  const doneSequence = state.sequence;
  now += 10;
  recorder.input();
  now += 10;
  recorder.turnStart(9);
  assert.equal(read().sequence, doneSequence);
});

test("createSubagentActivityRecorder: throttling, flush pendente e shutdown", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const dir = tempDir();
  const file = join(dir, "activity.json");
  let now = 1_000_000;
  const recorder = createSubagentActivityRecorder({
    runningChildId: "child-1",
    activityFile: file,
    now: () => now,
  });
  const read = () => {
    const result = readSubagentActivityFile(file, "child-1");
    assert.equal(result.ok, true);
    return result.ok ? result.activity : (null as never);
  };

  recorder.sessionStart();
  assert.equal(read().latestEvent, "session_start");

  // Evento throttled dentro de 500ms fica agendado até o timer disparar.
  recorder.messageUpdate("delta");
  assert.equal(read().latestEvent, "session_start");
  now += 100;
  t.mock.timers.tick(500);
  let state = read();
  assert.equal(state.latestEvent, "message_update");
  assert.equal(state.activeScope, "streaming");
  assert.equal(state.messageEventType, "delta");

  // Mais um throttled agenda; outro pedido enquanto pendente não agenda nada novo.
  now += 100;
  recorder.messageUpdate("delta-2");
  recorder.toolExecutionUpdate("call-1", "read");
  now += 400;
  t.mock.timers.tick(500);
  state = read();
  assert.equal(state.latestEvent, "tool_execution_update");
  assert.equal(state.toolCallId, "call-1");

  // Evento imediato limpa o flush pendente e grava na hora.
  now += 100;
  recorder.messageUpdate("delta-3");
  now += 10;
  recorder.toolCall("call-2", "bash");
  t.mock.timers.tick(1_000);
  state = read();
  assert.equal(state.latestEvent, "tool_call");
  assert.equal(state.toolCallId, "call-2");

  // provider redefine escopo; turnStart com tool ativo mantém o escopo tool.
  now += 10;
  recorder.beforeProviderRequest();
  assert.equal(read().activeScope, "provider");

  now += 10;
  recorder.toolExecutionStart("call-3", "read");
  recorder.turnStart(1);
  assert.equal(read().activeScope, "tool");

  // toolExecutionUpdate sem parâmetros preserva os anteriores.
  now += 10;
  recorder.toolExecutionUpdate();
  t.mock.timers.tick(500);
  state = read();
  assert.equal(state.latestEvent, "tool_execution_update");
  assert.equal(state.toolCallId, "call-3");

  // sessionShutdown não-quit apenas desabilita.
  recorder.sessionShutdown("reload");
  const seq = read().sequence;
  now += 10;
  recorder.input();
  assert.equal(read().sequence, seq);

  // recorder separado para quit: marca done e desabilita.
  const file2 = join(dir, "activity2.json");
  const rec2 = createSubagentActivityRecorder({
    runningChildId: "child-2",
    activityFile: file2,
    now: () => now,
  });
  rec2.sessionStart();
  rec2.sessionShutdown("quit");
  const res2 = readSubagentActivityFile(file2, "child-2");
  assert.equal(res2.ok, true);
  assert.equal(res2.ok && res2.activity.phase, "done");
  assert.equal(res2.ok && res2.activity.latestEvent, "session_shutdown");

  t.mock.timers.reset();
  rmSync(dir, { recursive: true, force: true });
});

test("createSubagentActivityRecorder desabilita após 3 falhas de escrita", () => {
  const dir = tempDir();
  // dirname do arquivo é um arquivo comum: mkdirSync falha em toda gravação.
  const blocker = join(dir, "blocker");
  writeFileSync(blocker, "x", "utf8");
  const file = join(blocker, "activity.json");
  let now = 1_000_000;
  const recorder = createSubagentActivityRecorder({
    runningChildId: "child-1",
    activityFile: file,
    now: () => now,
  });

  recorder.sessionStart(); // falha 1
  recorder.input(); // falha 2
  recorder.askQuestion(); // falha 3 -> disabled
  now += 10;
  recorder.input(); // ignorado
  assert.equal(existsSync(file), false);
  rmSync(dir, { recursive: true, force: true });
});
