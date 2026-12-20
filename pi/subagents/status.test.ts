import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  DEFAULT_STATUS_LINE_LIMIT,
  MAX_STATUS_NAME_LENGTH,
  SNAPSHOT_STALLED_AFTER_MS,
  advanceStatusState,
  capStatusLines,
  classifyStatus,
  createStatusState,
  forceStatusAfterInterrupt,
  formatElapsedDuration,
  formatStatusAggregate,
  formatStatusLine,
  formatTransitionLine,
  loadStatusConfig,
  normalizeStatusName,
  observeStatus,
  parseStatusConfig,
  type StatusObservation,
  type StatusSnapshot,
  type SubagentStatusState,
} from "./status.ts";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "subagents-status-"));
}

function presentObservation(overrides: Partial<Extract<StatusObservation, { snapshot: "present" }>> = {}) {
  return {
    snapshot: "present" as const,
    updatedAt: 5_000,
    sequence: 1,
    phase: "active" as const,
    activeScope: "turn",
    activeSince: 4_500,
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<StatusSnapshot> = {}): StatusSnapshot {
  return {
    kind: "active",
    elapsedMs: 5_000,
    elapsedText: "5s",
    activeSinceMs: 1_000,
    activeDurationText: "4s",
    activeScope: "turn",
    waitingSinceMs: null,
    waitingDurationText: null,
    latestEvent: "turn_start",
    activityLabel: "turn",
    snapshotState: "present",
    snapshotError: null,
    snapshotProblemText: null,
    statusLabel: null,
    ...overrides,
  };
}

test("parseStatusConfig valida esquema e rejeita chaves/chaves inválidas", () => {
  assert.deepEqual(parseStatusConfig({ status: { enabled: true } }), {
    enabled: true,
    lineLimit: DEFAULT_STATUS_LINE_LIMIT,
  });
  assert.deepEqual(parseStatusConfig({ status: { enabled: false } }), {
    enabled: false,
    lineLimit: DEFAULT_STATUS_LINE_LIMIT,
  });

  assert.throws(() => parseStatusConfig(null), /root must be an object/);
  assert.throws(() => parseStatusConfig([]), /root must be an object/);
  assert.throws(() => parseStatusConfig("x"), /root must be an object/);
  assert.throws(() => parseStatusConfig({}), /status must be an object/);
  assert.throws(() => parseStatusConfig({ status: [] }), /status must be an object/);
  assert.throws(() => parseStatusConfig({ status: { enabled: true, extra: 1 } }), /unsupported key/);
  assert.throws(() => parseStatusConfig({ status: { enabled: "yes" } }), /enabled must be a boolean/);
});

test("loadStatusConfig: arquivo válido, fallback example, fallback padrão e erros", () => {
  const dir = tempDir();
  const configPath = join(dir, "config.json");
  const examplePath = join(dir, "config.json.example");

  writeFileSync(configPath, JSON.stringify({ status: { enabled: false } }), "utf8");
  assert.equal(loadStatusConfig(configPath, examplePath).enabled, false);

  rmSync(configPath);
  writeFileSync(examplePath, JSON.stringify({ status: { enabled: true } }), "utf8");
  assert.equal(loadStatusConfig(configPath, examplePath).enabled, true);

  rmSync(examplePath);
  assert.equal(loadStatusConfig(configPath, examplePath).enabled, true);

  // JSON inválido no config existente
  writeFileSync(configPath, "{ nope", "utf8");
  assert.throws(() => loadStatusConfig(configPath, examplePath), /Invalid JSON in subagent config/);

  // Config existente com schema inválido
  writeFileSync(configPath, JSON.stringify({ status: { enabled: 1 } }), "utf8");
  assert.throws(() => loadStatusConfig(configPath, examplePath), /status\.enabled must be a boolean/);

  // JSON inválido no example (config ausente)
  rmSync(configPath);
  writeFileSync(examplePath, "{ nope", "utf8");
  assert.throws(() => loadStatusConfig(configPath, examplePath), /Invalid JSON in subagent config/);

  // Erro não-ENOENT (configPath é diretório) propaga
  const asDir = join(dir, "as-dir");
  mkdirSync(asDir);
  assert.throws(() => loadStatusConfig(asDir, examplePath));

  rmSync(dir, { recursive: true, force: true });
});

test("formatElapsedDuration e normalizeStatusName", () => {
  assert.equal(formatElapsedDuration(-500), "0s");
  assert.equal(formatElapsedDuration(0), "0s");
  assert.equal(formatElapsedDuration(59_999), "59s");
  assert.equal(formatElapsedDuration(60_000), "1m");
  assert.equal(formatElapsedDuration(125_000), "2m");
  assert.equal(formatElapsedDuration(3_600_000), "1h 0m");
  assert.equal(formatElapsedDuration(3_661_000), "1h 1m");
  assert.equal(formatElapsedDuration(7_200_000), "2h 0m");

  assert.equal(normalizeStatusName("  worker   alpha  "), "worker alpha");
  assert.equal(normalizeStatusName("   "), "subagent");
  const long = "x".repeat(MAX_STATUS_NAME_LENGTH + 10);
  const normalized = normalizeStatusName(long);
  assert.equal(normalized.length, MAX_STATUS_NAME_LENGTH);
  assert.ok(normalized.endsWith("…"));
  assert.equal(normalizeStatusName("a".repeat(MAX_STATUS_NAME_LENGTH)), "a".repeat(MAX_STATUS_NAME_LENGTH));
});

test("createStatusState e observeStatus: transições, snapshots e problemas", () => {
  const pi = createStatusState({ source: "pi", startTimeMs: 1_000 });
  assert.equal(pi.currentKind, "starting");
  assert.equal(pi.snapshotState, "unseen");

  const claude = createStatusState({ source: "claude", startTimeMs: 2_000 });
  assert.equal(claude.currentKind, "running");
  assert.equal(claude.snapshotState, "unseen");
  // Claude ignora observações e interrupções
  assert.equal(observeStatus(claude, presentObservation(), 3_000), claude);
  assert.equal(forceStatusAfterInterrupt(claude, 3_000), claude);

  // Snapshot ausente/inválido/wrong-id
  const missing = observeStatus(
    pi,
    { snapshot: "missing" },
    3_000,
  );
  assert.equal(missing.snapshotState, "missing");
  assert.equal(missing.firstObservationAtMs, 3_000);
  assert.equal(missing.snapshotProblemSinceMs, 3_000);
  assert.equal(missing.snapshotError, null);

  const invalid = observeStatus(
    missing,
    { snapshot: "invalid", snapshotError: "boom" },
    3_500,
  );
  assert.equal(invalid.snapshotState, "invalid");
  assert.equal(invalid.snapshotError, "boom");
  assert.equal(invalid.snapshotProblemSinceMs, 3_000);
  assert.equal(invalid.firstObservationAtMs, 3_000);

  const wrongId = observeStatus(invalid, { snapshot: "wrong-id" }, 3_600);
  assert.equal(wrongId.snapshotState, "wrong-id");
  assert.equal(wrongId.snapshotError, null);

  // Present ativo
  const active = observeStatus(wrongId, presentObservation(), 4_000);
  assert.equal(active.snapshotState, "present");
  assert.equal(active.lastActivityAtMs, 5_000);
  assert.equal(active.lastActivitySequence, 1);
  assert.equal(active.activeNow, true);
  assert.equal(active.activeSinceMs, 4_500);
  assert.equal(active.activeScope, "turn");
  assert.equal(active.waitingSinceMs, null);
  assert.equal(active.phase, "active");
  assert.equal(active.snapshotProblemSinceMs, null);
  assert.equal(active.snapshotError, null);
  assert.equal(active.localOverrideAtMs, null);

  // Observação mais antiga/mesma seq mais baixa é ignorada
  assert.equal(
    observeStatus(active, presentObservation({ updatedAt: 4_999, sequence: 2 }), 4_100),
    active,
  );
  assert.equal(
    observeStatus(active, presentObservation({ updatedAt: 5_000, sequence: 0 }), 4_100),
    active,
  );

  // Present waiting
  const waiting = observeStatus(
    active,
    presentObservation({ updatedAt: 6_000, sequence: 2, phase: "waiting", waitingSince: 5_900 }),
    6_100,
  );
  assert.equal(waiting.activeNow, false);
  assert.equal(waiting.activeSinceMs, null);
  assert.equal(waiting.waitingSinceMs, 5_900);
  assert.equal(waiting.phase, "waiting");

  // Present com active=true explícito, mas phase "starting"
  const explicitActive = observeStatus(
    waiting,
    presentObservation({ updatedAt: 7_000, sequence: 3, phase: "starting", active: true, activeSince: undefined }),
    7_100,
  );
  assert.equal(explicitActive.activeNow, true);
  assert.equal(explicitActive.activeSinceMs, 7_000); // anterior ausente cai para updatedAt
  assert.equal(explicitActive.waitingSinceMs, null);

  // activeSince ausente e anterior ausente usa updatedAt
  const fresh = observeStatus(
    createStatusState({ source: "pi", startTimeMs: 100 }),
    presentObservation({ updatedAt: 800, sequence: 1, phase: "active", activeSince: undefined, activeScope: undefined }),
    900,
  );
  assert.equal(fresh.activeSinceMs, 800);
  assert.equal(fresh.activeScope, null);
  assert.equal(fresh.activityLabel, null);

  // waitingSince ausente e anterior ausente usa updatedAt
  const freshWaiting = observeStatus(
    createStatusState({ source: "pi", startTimeMs: 100 }),
    presentObservation({ updatedAt: 900, sequence: 1, phase: "waiting", waitingSince: undefined }),
    1_000,
  );
  assert.equal(freshWaiting.waitingSinceMs, 900);
});

test("observeStatus respeita localOverride após interrupção", () => {
  const initial = createStatusState({ source: "pi", startTimeMs: 1_000 });
  const present = observeStatus(initial, presentObservation(), 2_000);
  const interrupted = forceStatusAfterInterrupt(present, 3_000);

  assert.equal(interrupted.localOverrideAtMs, 3_000);
  assert.equal(interrupted.localOverrideSequence, 1);
  assert.equal(interrupted.currentKind, "waiting");
  assert.equal(interrupted.latestEvent, "interrupt_requested");
  assert.equal(interrupted.activityLabel, "interrupted");
  assert.equal(interrupted.phase, "waiting");
  assert.equal(interrupted.waitingSinceMs, 3_000);
  assert.equal(interrupted.firstObservationAtMs, 2_000);

  // Mais antigo que o override: bloqueado
  assert.equal(
    observeStatus(
      interrupted,
      presentObservation({ updatedAt: 2_999, sequence: 5, phase: "active" }),
      3_100,
    ),
    interrupted,
  );
  // Mesmo timestamp com seq <= override: bloqueado
  assert.equal(
    observeStatus(
      interrupted,
      presentObservation({ updatedAt: 3_000, sequence: 1, phase: "active" }),
      3_100,
    ),
    interrupted,
  );
  // Mais novo: aceito e limpa override
  const afterOverride = observeStatus(
    interrupted,
    presentObservation({ updatedAt: 3_100, sequence: 2, phase: "active" }),
    3_200,
  );
  assert.equal(afterOverride.snapshotState, "present");
  assert.equal(afterOverride.localOverrideAtMs, null);
  assert.equal(afterOverride.localOverrideSequence, null);
  assert.equal(afterOverride.phase, "active");
});

test("classifyStatus: claude, present (active/waiting/done/starting/stalled) e problemas", () => {
  const claude = classifyStatus(createStatusState({ source: "claude", startTimeMs: 1_000 }), 6_000);
  assert.equal(claude.kind, "running");
  assert.equal(claude.elapsedMs, 5_000);
  assert.equal(claude.elapsedText, "5s");
  assert.equal(claude.statusLabel, null);
  assert.equal(claude.activeDurationText, null);
  assert.equal(claude.waitingDurationText, null);

  // Present active + durações
  let state = createStatusState({ source: "pi", startTimeMs: 1_000 });
  state = observeStatus(state, presentObservation({ updatedAt: 5_000, sequence: 1, phase: "active", activeSince: 4_000 }), 5_000);
  let snap = classifyStatus(state, 6_000);
  assert.equal(snap.kind, "active");
  assert.equal(snap.activeDurationText, "2s");
  assert.equal(snap.waitingDurationText, null);
  assert.equal(snap.statusLabel, null);

  // Present waiting
  state = observeStatus(
    state,
    presentObservation({ updatedAt: 6_000, sequence: 2, phase: "waiting", waitingSince: 5_000 }),
    6_000,
  );
  snap = classifyStatus(state, 7_000);
  assert.equal(snap.kind, "waiting");
  assert.equal(snap.waitingDurationText, "2s");
  assert.equal(snap.activeDurationText, null);

  // Present done -> waiting com statusLabel done
  state = { ...observeStatus(state, presentObservation({ updatedAt: 7_000, sequence: 3, phase: "done" }), 7_000) };
  snap = classifyStatus(state, 8_000);
  assert.equal(snap.kind, "waiting");
  assert.equal(snap.statusLabel, "done");

  // Present starting recente
  state = { ...observeStatus(createStatusState({ source: "pi", startTimeMs: 1_000 }), presentObservation({ updatedAt: 2_000, sequence: 1, phase: "starting" }), 2_000) };
  snap = classifyStatus(state, 3_000);
  assert.equal(snap.kind, "starting");
  assert.equal(snap.statusLabel, null);

  // Present starting antigo -> stalled
  snap = classifyStatus(state, 2_000 + SNAPSHOT_STALLED_AFTER_MS);
  assert.equal(snap.kind, "stalled");
  assert.equal(snap.statusLabel, null);

  // Sem snapshot e recente -> starting; antigo -> stalled
  const unseen = createStatusState({ source: "pi", startTimeMs: 10_000 });
  snap = classifyStatus(unseen, 20_000);
  assert.equal(snap.kind, "starting");
  assert.equal(snap.snapshotProblemText, null);

  let wrong = observeStatus(unseen, { snapshot: "wrong-id" }, 10_000);
  snap = classifyStatus(wrong, 20_000);
  assert.equal(snap.kind, "starting");
  assert.equal(snap.statusLabel, null);
  assert.equal(snap.snapshotProblemText, "10s");

  snap = classifyStatus(wrong, 10_000 + SNAPSHOT_STALLED_AFTER_MS);
  assert.equal(snap.kind, "stalled");
  assert.equal(snap.statusLabel, "wrong activity id");

  // Com snapshot válido anterior + problema recente: mantém último kind saudável
  const validActive: SubagentStatusState = {
    ...state,
    // volta a um estado "present" ativo manualmente e depois marca problema
    snapshotState: "invalid",
    snapshotError: "bad",
    snapshotProblemSinceMs: 50_000,
    lastActivityAtMs: 40_000,
    activeNow: true,
    phase: "active",
    currentKind: "active",
  };
  snap = classifyStatus(validActive, 60_000);
  assert.equal(snap.kind, "active");
  assert.equal(snap.statusLabel, null);
  assert.equal(snap.snapshotProblemText, "10s");

  const validWaiting: SubagentStatusState = {
    ...validActive,
    snapshotState: "wrong-id",
    activeNow: false,
    waitingSinceMs: 30_000,
    phase: "waiting",
    currentKind: "waiting",
  };
  snap = classifyStatus(validWaiting, 60_000);
  assert.equal(snap.kind, "waiting");
  assert.equal(snap.statusLabel, "wrong activity id");

  const validDone: SubagentStatusState = {
    ...validActive,
    activeNow: false,
    waitingSinceMs: null,
    phase: "done",
    currentKind: "waiting",
  };
  snap = classifyStatus(validDone, 60_000);
  assert.equal(snap.kind, "waiting");

  const validPrevStalled: SubagentStatusState = {
    ...validActive,
    activeNow: false,
    waitingSinceMs: null,
    phase: "starting",
    currentKind: "stalled",
  };
  snap = classifyStatus(validPrevStalled, 60_000);
  assert.equal(snap.kind, "starting");

  const validKeep: SubagentStatusState = {
    ...validActive,
    activeNow: false,
    waitingSinceMs: null,
    phase: "starting",
    currentKind: "active",
  };
  snap = classifyStatus(validKeep, 60_000);
  assert.equal(snap.kind, "active");

  // Problema persiste >= 60s -> stalled
  const stalledProblem: SubagentStatusState = {
    ...validActive,
    snapshotState: "missing",
    snapshotProblemSinceMs: 0,
  };
  snap = classifyStatus(stalledProblem, SNAPSHOT_STALLED_AFTER_MS);
  assert.equal(snap.kind, "stalled");

  // snapshotProblemSinceMs null cai para now (0ms de problema)
  const stalledNoSince: SubagentStatusState = {
    ...validActive,
    snapshotProblemSinceMs: null,
  };
  snap = classifyStatus(stalledNoSince, 60_000);
  assert.equal(snap.kind, "active");
});

test("advanceStatusState detecta stalled e recovered", () => {
  const start = createStatusState({ source: "pi", startTimeMs: 0 });
  const first = advanceStatusState(start, 1_000);
  assert.equal(first.transition, null);
  assert.equal(first.snapshot.kind, "starting");
  assert.equal(first.nextState.currentKind, "starting");

  // Sem snapshot e após 60s -> stalled
  const stalled = advanceStatusState(first.nextState, SNAPSHOT_STALLED_AFTER_MS);
  assert.equal(stalled.snapshot.kind, "stalled");
  assert.equal(stalled.transition, "stalled");
  assert.equal(stalled.nextState.currentKind, "stalled");

  // Continua stalled: não repete transição
  const stillStalled = advanceStatusState(stalled.nextState, SNAPSHOT_STALLED_AFTER_MS + 1_000);
  assert.equal(stillStalled.transition, null);

  // Recupera com snapshot ativo
  const presentState = observeStatus(
    stalled.nextState,
    presentObservation({ updatedAt: 70_000, sequence: 1, phase: "active", activeSince: 70_000 }),
    70_000,
  );
  const recovered = advanceStatusState(presentState, 71_000);
  assert.equal(recovered.snapshot.kind, "active");
  assert.equal(recovered.transition, "recovered");
  assert.equal(recovered.nextState.currentKind, "active");

  // Recupera para waiting
  const waitingState = observeStatus(
    stalled.nextState,
    presentObservation({ updatedAt: 70_000, sequence: 1, phase: "waiting", waitingSince: 70_000 }),
    70_000,
  );
  const recoveredWaiting = advanceStatusState(waitingState, 71_000);
  assert.equal(recoveredWaiting.transition, "recovered");

  // Stalled -> starting não é recovered
  const recoveredStarting = advanceStatusState(
    { ...stalled.nextState, snapshotState: "present", phase: "starting", firstObservationAtMs: 69_500 },
    70_000,
  );
  assert.equal(recoveredStarting.snapshot.kind, "starting");
  assert.equal(recoveredStarting.transition, null);
});

test("formatStatusLine cobre todos os kinds e detalhes", () => {
  assert.equal(
    formatStatusLine("worker", makeSnapshot({ kind: "starting", elapsedText: "3s", statusLabel: null })),
    "worker running 3s, starting.",
  );
  assert.equal(
    formatStatusLine("worker", makeSnapshot({ kind: "starting", elapsedText: "3s", statusLabel: "wrong activity id" })),
    "worker running 3s, starting (wrong activity id).",
  );
  assert.equal(
    formatStatusLine("worker", makeSnapshot({ kind: "running", elapsedText: "4s" })),
    "worker running 4s.",
  );
  assert.equal(
    formatStatusLine(
      "worker",
      makeSnapshot({
        kind: "active",
        elapsedText: "5s",
        activityLabel: "tool",
        activeDurationText: "2s",
      }),
    ),
    "worker running 5s, active (tool 2s).",
  );
  // Sem label de atividade -> "active"; scope como fallback; sem duração
  assert.equal(
    formatStatusLine(
      "worker",
      makeSnapshot({
        kind: "active",
        elapsedText: "5s",
        activityLabel: null,
        activeScope: null,
        activeDurationText: null,
      }),
    ),
    "worker running 5s, active.",
  );
  assert.equal(
    formatStatusLine(
      "worker",
      makeSnapshot({
        kind: "active",
        elapsedText: "5s",
        activityLabel: null,
        activeScope: "provider",
        activeDurationText: null,
      }),
    ),
    "worker running 5s, active (provider).",
  );
  assert.equal(
    formatStatusLine(
      "worker",
      makeSnapshot({
        kind: "waiting",
        elapsedText: "5s",
        waitingDurationText: "3s",
        statusLabel: null,
      }),
    ),
    "worker running 5s, waiting 3s.",
  );
  assert.equal(
    formatStatusLine(
      "worker",
      makeSnapshot({
        kind: "waiting",
        elapsedText: "5s",
        waitingDurationText: null,
        statusLabel: "done",
      }),
    ),
    "worker running 5s, waiting (done).",
  );
  assert.equal(
    formatStatusLine(
      "worker",
      makeSnapshot({
        kind: "waiting",
        elapsedText: "5s",
        waitingDurationText: null,
        statusLabel: "wrong activity id",
      }),
    ),
    "worker running 5s, waiting (wrong activity id).",
  );
  assert.equal(
    formatStatusLine(
      "worker",
      makeSnapshot({
        kind: "stalled",
        elapsedText: "70s",
        statusLabel: "wrong activity id",
        snapshotProblemText: "65s",
      }),
    ),
    "worker running 70s, stalled 65s (wrong activity id).",
  );
  assert.equal(
    formatStatusLine(
      "worker",
      makeSnapshot({
        kind: "stalled",
        elapsedText: "70s",
        statusLabel: null,
        snapshotProblemText: null,
      }),
    ),
    "worker running 70s, stalled.",
  );
  // Nome longo é truncado e normalizado
  const longLine = formatStatusLine("  nome   muito  longo  ", makeSnapshot({ kind: "running", elapsedText: "1s" }));
  assert.equal(longLine, "nome muito longo running 1s.");
});

test("formatTransitionLine cobre recovered e stalled", () => {
  assert.equal(
    formatTransitionLine(
      "worker",
      makeSnapshot({
        kind: "active",
        elapsedText: "9s",
        activityLabel: "turn",
        activeDurationText: "1s",
      }),
      "recovered",
    ),
    "worker running 9s, recovered; active (turn 1s).",
  );
  assert.equal(
    formatTransitionLine(
      "worker",
      makeSnapshot({
        kind: "waiting",
        elapsedText: "9s",
        waitingDurationText: "2s",
      }),
      "recovered",
    ),
    "worker running 9s, recovered; waiting 2s.",
  );
  assert.equal(
    formatTransitionLine(
      "worker",
      makeSnapshot({ kind: "stalled", elapsedText: "70s", statusLabel: null, snapshotProblemText: null }),
      "stalled",
    ),
    "worker running 70s, stalled.",
  );
});

test("capStatusLines e formatStatusAggregate", () => {
  assert.deepEqual(capStatusLines(["a", "b"], 4), { visibleLines: ["a", "b"], overflow: 0 });
  assert.deepEqual(capStatusLines(["a", "b", "c"], 2), { visibleLines: ["a", "b"], overflow: 1 });

  assert.equal(
    formatStatusAggregate(["a", "b"], 4),
    "Subagent status:\n• a\n• b",
  );
  assert.equal(
    formatStatusAggregate(["a", "b", "c"], 2),
    "Subagent status:\n• a\n• b\n• +1 more running.",
  );
});
