import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  __pollForExitTest__,
  closeSurface,
  createSurface,
  createSurfaceSplit,
  inboxDir,
  isMuxAvailable,
  muxSetupHint,
  pollForExit,
  readScreen,
  readScreenAsync,
  sendCommand,
  sendLongCommand,
  sendMessage,
  shellEscape,
  stopSurface,
  SURFACE_STOP_GRACE_MS,
} from "./surface.ts";

async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timeout waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "subagents-surface-"));
}

test("isMuxAvailable depende de pi no PATH e muxSetupHint é texto fixo", () => {
  const dir = tempDir();
  const originalPath = process.env.PATH;
  try {
    // PATH mínimo com sh, mas sem pi
    symlinkSync("/bin/sh", join(dir, "sh"));
    process.env.PATH = dir;
    assert.equal(isMuxAvailable(), false);

    const bin = join(dir, "pi");
    writeFileSync(bin, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    process.env.PATH = dir;
    assert.equal(isMuxAvailable(), true);
  } finally {
    process.env.PATH = originalPath;
    rmSync(dir, { recursive: true, force: true });
  }
  assert.match(muxSetupHint(), /PATH/);
});

test("shellEscape e inboxDir sanitizam valores", () => {
  assert.equal(shellEscape("abc"), "'abc'");
  assert.equal(shellEscape("a'b"), "'a'\\''b'");
  assert.equal(shellEscape("a 'b' c"), "'a '\\''b'\\'' c'");

  const dir = inboxDir("proc-weird/name space!");
  assert.equal(dir.endsWith("pi-subagents-inbox/proc-weird_name_space_"), true);
  assert.equal(dir.includes(`pi-subagents-inbox${join("/", "")}`), true);
});

test("createSurface e createSurfaceSplit geram ids sanitizados e distintos", () => {
  const a = createSurface("worker/alpha");
  const b = createSurfaceSplit("worker/alpha", "right");
  const empty = createSurface("");
  const weird = createSurfaceSplit("", "left", "x");
  assert.match(a, /^proc-worker_alpha-[0-9a-f]+$/);
  assert.match(b, /^proc-worker_alpha-[0-9a-f]+$/);
  assert.notEqual(a, b);
  assert.match(empty, /^proc-subagent-[0-9a-f]+$/);
  assert.match(weird, /^proc-subagent-[0-9a-f]+$/);
});

test("sendCommand captura stdout/stderr, limita saída e recusa segundo processo", async (t) => {
  const surface = createSurface("cmd");
  assert.equal(readScreen(surface).trim(), "");
  assert.equal((await readScreenAsync(surface)).trim(), "");

  sendCommand(surface, "printf 'out1\\nout2\\n'; printf 'err1\\n' >&2");
  await waitFor(() => readScreen(surface, 100).includes("err1"));
  const screen = await readScreenAsync(surface, 2);
  assert.equal(screen.trim().split("\n").length, 2);

  // Enquanto o processo cat está vivo, um segundo sendCommand falha.
  const live = createSurface("live");
  sendCommand(live, "cat");
  assert.throws(() => sendCommand(live, "echo nope"), /já está rodando um processo/);

  // Encerra o processo vivo com timers falsos para não deixar o SIGKILL de 3s pendente.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  closeSurface(live);
  t.mock.timers.tick(3_000);
  t.mock.timers.reset();
  assert.equal(readScreen(live).trim(), "");

  // Saída acima do limite é truncada para 400 linhas.
  const big = createSurface("big");
  sendCommand(big, "seq 1 450");
  await waitFor(() => readScreen(big, 500).includes("450"));
  const lines = readScreen(big, 500).trim().split("\n");
  assert.equal(lines.length, 400);
  assert.equal(lines[0], "51");
  assert.equal(lines[lines.length - 1], "450");
  // readScreen com lines <= 0 ainda devolve ao menos 1 linha
  assert.equal(readScreen(big, -5).trim(), "450");

  // closeSurface em surface inexistente é no-op.
  closeSurface("proc-does-not-exist");
});

test("sendCommand cobre erro de spawn (bash ausente no PATH)", async () => {
  const surface = createSurface("spawnerr");
  const originalPath = process.env.PATH;
  try {
    process.env.PATH = "";
    sendCommand(surface, "echo nunca");
    await waitFor(() => readScreen(surface, 10).includes("erro ao iniciar o subagent"));
    assert.match(readScreen(surface), /erro ao iniciar o subagent/);
  } finally {
    process.env.PATH = originalPath;
  }
});

test("closeSurface em processo vivo agenda SIGKILL", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const surface = createSurface("kill");
  sendCommand(surface, "cat");
  assert.ok(!readScreen(surface).includes("erro"));
  closeSurface(surface);
  t.mock.timers.tick(3_000);
  assert.equal(readScreen(surface), "");
  t.mock.timers.reset();
});

test("stopSurface encerra o grupo de processos e recusa repetição", async () => {
  assert.equal(stopSurface("proc-inexistente"), false);
  const fresh = createSurface("fresh");
  assert.equal(stopSurface(fresh), false, "sem processo iniciado");

  const surface = createSurface("stop");
  sendCommand(surface, "sleep 30 & echo pronto; wait");
  await waitFor(() => readScreen(surface).includes("pronto"));
  const started = Date.now();
  assert.equal(stopSurface(surface), true);
  assert.equal(stopSurface(surface), false);
  const result = await pollForExit(surface, new AbortController().signal, { interval: 10 });
  assert.notEqual(result.reason, "sentinel");
  assert.ok(Date.now() - started < 1_500, "grupo inteiro encerrado rápido");
  closeSurface(surface);
  closeSurface(fresh);
});

test("stopSurface escala para SIGKILL quando o processo ignora SIGTERM", async () => {
  const surface = createSurface("trapped");
  sendCommand(surface, "trap '' TERM; echo preso; while true; do sleep 1; done");
  await waitFor(() => readScreen(surface).includes("preso"));
  const started = Date.now();
  assert.equal(stopSurface(surface), true);
  const result = await pollForExit(surface, new AbortController().signal, { interval: 20 });
  assert.notEqual(result.reason, "sentinel");
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= SURFACE_STOP_GRACE_MS - 200, `SIGKILL cedo demais: ${elapsed}ms`);
  closeSurface(surface);
});

test("sendLongCommand grava script com preamble e executa; default usa tmpdir", async () => {
  const dir = tempDir();
  const scriptPath = join(dir, "nested", "run.sh");
  const surface = createSurface("long");
  const returned = sendLongCommand(surface, "echo long-output", {
    scriptPath,
    scriptPreamble: "set -e\n",
  });
  assert.equal(returned, scriptPath);
  const script = readFileSync(scriptPath, "utf8");
  assert.match(script, /^#!\/bin\/bash\nset -e\necho long-output\n$/);
  await waitFor(() => readScreen(surface).includes("long-output"));

  // Sem scriptPath: cai no tmpdir (redirecionado para o temp do teste).
  const originalTmpdir = process.env.TMPDIR;
  const originalTmp = process.env.TMP;
  process.env.TMPDIR = dir;
  process.env.TMP = dir;
  try {
    const surface2 = createSurface("long-default");
    const defaultPath = sendLongCommand(surface2, "echo default-output");
    assert.equal(defaultPath.startsWith(dir), true);
    assert.equal(existsSync(defaultPath), true);
    assert.match(defaultPath, /pi-subagent-scripts/);
    await waitFor(() => readScreen(surface2).includes("default-output"));
    closeSurface(surface2);
  } finally {
    if (originalTmpdir === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = originalTmpdir;
    if (originalTmp === undefined) delete process.env.TMP;
    else process.env.TMP = originalTmp;
  }
  rmSync(dir, { recursive: true, force: true });
});

test("sendMessage escreve no inbox do surface", () => {
  const dir = tempDir();
  const originalTmpdir = process.env.TMPDIR;
  process.env.TMPDIR = dir;
  try {
    const surface = createSurface("inbox-test");
    sendMessage(surface, "olá");
    const inbox = inboxDir(surface);
    assert.equal(inbox.startsWith(dir), true);
    const files = readdirSync(inbox);
    assert.equal(files.length, 1);
    assert.deepEqual(JSON.parse(readFileSync(join(inbox, files[0]), "utf8")), { text: "olá" });
    closeSurface(surface);
    assert.equal(existsSync(inbox), false);
  } finally {
    if (originalTmpdir === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = originalTmpdir;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("interpretExitSidecar cobre erro, default e sucesso", () => {
  const { interpretExitSidecar } = __pollForExitTest__;
  assert.deepEqual(interpretExitSidecar({ type: "error", errorMessage: "  boom  " }), {
    reason: "error",
    exitCode: 1,
    errorMessage: "  boom  ",
  });
  assert.deepEqual(interpretExitSidecar({ type: "error" }), {
    reason: "error",
    exitCode: 1,
    errorMessage: "O subagent saiu com stopReason=error (sem errorMessage no sidecar).",
  });
  assert.deepEqual(interpretExitSidecar({ type: "error", errorMessage: "   " }), {
    reason: "error",
    exitCode: 1,
    errorMessage: "O subagent saiu com stopReason=error (sem errorMessage no sidecar).",
  });
  assert.deepEqual(interpretExitSidecar({ type: "done" }), { reason: "done", exitCode: 0 });
  assert.deepEqual(interpretExitSidecar({ type: "aborted" }), { reason: "aborted", exitCode: 143 });
  assert.deepEqual(interpretExitSidecar(null), { reason: "done", exitCode: 0 });
});

test("pollForExit lê sidecar de erro/sucesso e trata sidecar inválido", async () => {
  const dir = tempDir();

  // Sidecar de erro é consumido (removido).
  const sessionError = join(dir, "s-error.jsonl");
  writeFileSync(`${sessionError}.exit`, JSON.stringify({ type: "error", errorMessage: "falhou" }), "utf8");
  const errorResult = await pollForExit("proc-x", new AbortController().signal, {
    interval: 10,
    sessionFile: sessionError,
  });
  assert.deepEqual(errorResult, { reason: "error", exitCode: 1, errorMessage: "falhou" });
  assert.equal(existsSync(`${sessionError}.exit`), false);

  // Sidecar de sucesso
  const sessionDone = join(dir, "s-done.jsonl");
  writeFileSync(`${sessionDone}.exit`, JSON.stringify({ type: "done" }), "utf8");
  assert.deepEqual(
    await pollForExit("proc-x", new AbortController().signal, {
      interval: 10,
      sessionFile: sessionDone,
    }),
    { reason: "done", exitCode: 0 },
  );

  // Sidecar de abort do pane nativo
  const sessionAborted = join(dir, "s-aborted.jsonl");
  writeFileSync(`${sessionAborted}.exit`, JSON.stringify({ type: "aborted" }), "utf8");
  assert.deepEqual(
    await pollForExit("proc-x", new AbortController().signal, {
      interval: 10,
      sessionFile: sessionAborted,
    }),
    { reason: "aborted", exitCode: 143 },
  );

  // Sidecar inválido é ignorado; sentinelFile encerra.
  const sessionBad = join(dir, "s-bad.jsonl");
  const sentinel = join(dir, "sentinel.flag");
  writeFileSync(`${sessionBad}.exit`, "{ nope", "utf8");
  writeFileSync(sentinel, "1", "utf8");
  assert.deepEqual(
    await pollForExit("proc-x", new AbortController().signal, {
      interval: 10,
      sessionFile: sessionBad,
      sentinelFile: sentinel,
    }),
    { reason: "sentinel", exitCode: 0 },
  );
  assert.equal(existsSync(`${sessionBad}.exit`), true);

  rmSync(dir, { recursive: true, force: true });
});

test("pollForExit usa eco __SUBAGENT_DONE__ n, código de saída e onTick", async () => {
  const surface = createSurface("sentinel");
  sendCommand(surface, "printf '__SUBAGENT_DONE_7__\\n'");
  let ticks = 0;
  const result = await pollForExit(surface, new AbortController().signal, {
    interval: 10,
    onTick: () => {
      ticks += 1;
    },
  });
  assert.deepEqual(result, { reason: "sentinel", exitCode: 7 });
  assert.equal(typeof ticks, "number");

  // Processo sai 0 sem echo -> done 0
  const ok = createSurface("exit0");
  sendCommand(ok, "true");
  assert.deepEqual(
    await pollForExit(ok, new AbortController().signal, { interval: 10 }),
    { reason: "done", exitCode: 0 },
  );

  // Processo sai != 0 sem echo -> error com código
  const fail = createSurface("exit3");
  sendCommand(fail, "exit 3");
  assert.deepEqual(
    await pollForExit(fail, new AbortController().signal, { interval: 10 }),
    { reason: "error", exitCode: 3 },
  );

  // onTick cria sentinelFile: encerra na iteração seguinte com sentinel.
  const dir = tempDir();
  const flag = join(dir, "flag");
  let ticked = false;
  const res = await pollForExit("proc-no-state", new AbortController().signal, {
    interval: 10,
    sentinelFile: flag,
    onTick: () => {
      ticked = true;
      writeFileSync(flag, "1", "utf8");
    },
  });
  assert.equal(ticked, true);
  assert.deepEqual(res, { reason: "sentinel", exitCode: 0 });

  e2e: {
    closeSurface(surface);
    closeSurface(ok);
    closeSurface(fail);
  }
  rmSync(dir, { recursive: true, force: true });
});

test("pollForExit trata abort imediato e durante espera", async () => {
  await assert.rejects(
    () => pollForExit("proc-abort", AbortSignal.abort(), { interval: 10 }),
    /Abortado enquanto esperava o subagent terminar/,
  );

  // Abort síncrono dentro do onTick: rejeita antes de criar o timer.
  const controller = new AbortController();
  await assert.rejects(
    () =>
      pollForExit("proc-abort", controller.signal, {
        interval: 1_000,
        onTick: () => controller.abort(),
      }),
    /Abortado/,
  );

  // Abort enquanto dorme entre ticks.
  const controller2 = new AbortController();
  const timer = setTimeout(() => controller2.abort(), 20);
  await assert.rejects(
    () => pollForExit("proc-abort", controller2.signal, { interval: 1_000 }),
    /Abortado/,
  );
  clearTimeout(timer);
});
