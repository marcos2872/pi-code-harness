import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  attachCommand,
  closeTmuxSession,
  isTmuxAvailable,
  killTmuxServer,
  openTmuxChat,
  planOpenChat,
  runTmux,
  startTmuxSession,
  stopTmuxSession,
  tmuxBin,
  tmuxCapture,
  tmuxConfigPath,
  tmuxPaneInfo,
  tmuxSessionAlive,
  tmuxSessionName,
  tmuxSocket,
} from "./tmux.ts";

const ENV_KEYS = [
  "PI_SUBAGENTS_TMUX_BIN",
  "PI_SUBAGENTS_TMUX_SOCKET",
  "PI_SUBAGENTS_AMBIENT_TMUX_BIN",
  "PI_SUBAGENTS_TERMINAL",
  "FAKE_TMUX_LOG",
  "FAKE_TMUX_LIST",
  "FAKE_TMUX_CAPTURE",
  "FAKE_TMUX_PID",
  "FAKE_TMUX_FAIL",
  "TMUX",
  "TERM_PROGRAM",
  "GHOSTTY_RESOURCES_DIR",
] as const;

function snapshotEnv(): Record<string, string | undefined> {
  const saved: Record<string, string | undefined> = {};
  for (const key of ENV_KEYS) saved[key] = process.env[key];
  return saved;
}

function restoreEnv(saved: Record<string, string | undefined>): void {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
}

function clearEnv(): void {
  for (const key of ENV_KEYS) delete process.env[key];
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timeout waiting condition");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function setupFakeTmux(dir: string): { bin: string; log: string } {
  const bin = join(dir, "fake-tmux");
  const log = join(dir, "tmux.log");
  writeFileSync(
    bin,
    `#!/bin/bash
printf '%s\\n' "$*" >> "$FAKE_TMUX_LOG"
if [ "\${FAKE_TMUX_FAIL:-0}" = "1" ]; then
  echo "fake tmux fail" >&2
  exit 1
fi
case " $* " in
  *" -V "*) echo "tmux 3.8"; exit 0;;
  *" list-panes "*) printf '%s\\n' "\${FAKE_TMUX_LIST:-}"; exit 0;;
  *" capture-pane "*) printf '%s' "\${FAKE_TMUX_CAPTURE:-}"; exit 0;;
  *" display-message "*) printf '%s\\n' "\${FAKE_TMUX_PID:-}"; exit 0;;
esac
exit 0
`,
    "utf8",
  );
  chmodSync(bin, 0o755);
  process.env.PI_SUBAGENTS_TMUX_BIN = bin;
  process.env.PI_SUBAGENTS_TMUX_SOCKET = `test-sock-${process.pid}`;
  process.env.FAKE_TMUX_LOG = log;
  return { bin, log };
}

test("tmux helpers: nome de sessão, config, binário e socket", () => {
  const saved = snapshotEnv();
  const dir = mkdtempSync(join(tmpdir(), "subagents-tmux-"));
  try {
    clearEnv();
    assert.equal(tmuxBin(), "tmux");
    assert.match(tmuxSocket(), new RegExp(`^pi-code-subagents-${process.pid}$`));
    assert.equal(tmuxSessionName("proc-a.b:c"), "proc-a_b_c");
    assert.equal(tmuxSessionName(""), "subagent");

    const config = tmuxConfigPath();
    assert.equal(config, tmuxConfigPath());
    assert.ok(existsSync(config));
    const content = readFileSync(config, "utf8");
    assert.match(content, /remain-on-exit on/);
    assert.match(content, /status off/);
    assert.match(content, /extended-keys on/);
    assert.match(content, /extended-keys-format csi-u/);

    const { bin } = setupFakeTmux(dir);
    assert.equal(tmuxBin(), bin);
    assert.equal(isTmuxAvailable(), true);
    process.env.PI_SUBAGENTS_TMUX_BIN = join(dir, "missing-tmux");
    assert.equal(isTmuxAvailable(), false);
  } finally {
    restoreEnv(saved);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runTmux, startTmuxSession, paneInfo e capture usam o fake tmux", () => {
  const saved = snapshotEnv();
  const dir = mkdtempSync(join(tmpdir(), "subagents-tmux-run-"));
  try {
    clearEnv();
    const { log } = setupFakeTmux(dir);

    const version = runTmux(["-V"]);
    assert.equal(version.ok, true);
    assert.match(version.stdout, /tmux 3\.8/);

    const started = startTmuxSession("proc-test.1", "echo oi", {
      width: 100,
      height: 30,
      cwd: "/tmp",
    });
    assert.equal(started.ok, true);
    const logged = readFileSync(log, "utf8");
    assert.match(logged, /new-session -d -s proc-test_1 -x 100 -y 30 -c \/tmp echo oi/);

    process.env.FAKE_TMUX_LIST = "0::4321";
    assert.deepEqual(tmuxPaneInfo("proc-x"), {
      exists: true,
      dead: false,
      exitCode: null,
      pid: 4321,
    });
    assert.equal(tmuxSessionAlive("proc-x"), true);

    process.env.FAKE_TMUX_LIST = "1:7:4321";
    assert.deepEqual(tmuxPaneInfo("proc-x"), {
      exists: true,
      dead: true,
      exitCode: 7,
      pid: 4321,
    });
    assert.equal(tmuxSessionAlive("proc-x"), false);

    process.env.FAKE_TMUX_LIST = "1::4321";
    assert.equal(tmuxPaneInfo("proc-x").exitCode, null);

    process.env.FAKE_TMUX_LIST = "";
    assert.deepEqual(tmuxPaneInfo("proc-x"), {
      exists: false,
      dead: false,
      exitCode: null,
      pid: null,
    });

    process.env.FAKE_TMUX_LIST = "0::4321";
    process.env.FAKE_TMUX_CAPTURE = "linha 1\nlinha 2\n";
    assert.equal(tmuxCapture("proc-x"), "linha 1\nlinha 2\n");

    process.env.FAKE_TMUX_FAIL = "1";
    const failed = runTmux(["list-panes"]);
    assert.equal(failed.ok, false);
    assert.match(failed.stderr, /fake tmux fail/);
    assert.equal(tmuxPaneInfo("proc-x").exists, false);
    assert.equal(tmuxCapture("proc-x"), null);
  } finally {
    restoreEnv(saved);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("stopTmuxSession e closeTmuxSession encerram o processo e logam comandos", async () => {
  const saved = snapshotEnv();
  const dir = mkdtempSync(join(tmpdir(), "subagents-tmux-stop-"));
  try {
    clearEnv();
    const { log } = setupFakeTmux(dir);
    process.env.FAKE_TMUX_LIST = "";
    assert.equal(stopTmuxSession("missing"), false);

    const child = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    try {
      process.env.FAKE_TMUX_LIST = `0::${child.pid}`;
      assert.equal(stopTmuxSession("proc-stop", 10), true);
      await exited;
      process.env.FAKE_TMUX_LIST = `1::${child.pid}`;
      assert.equal(stopTmuxSession("proc-stop"), false, "pane já morto");
      assert.equal(stopTmuxSession("proc-stop"), false);
    } finally {
      if (child.exitCode === null) {
        try {
          process.kill(-child.pid!, "SIGKILL");
        } catch {}
      }
    }

    const child2 = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
    const exited2 = new Promise<void>((resolve) => child2.once("exit", () => resolve()));
    try {
      process.env.FAKE_TMUX_LIST = `0::${child2.pid}`;
      closeTmuxSession("proc-close");
      await exited2;
      assert.match(readFileSync(log, "utf8"), /kill-session -t proc-close/);
    } finally {
      if (child2.exitCode === null) {
        try {
          process.kill(-child2.pid!, "SIGKILL");
        } catch {}
      }
    }

    process.env.FAKE_TMUX_LIST = "0::";
    assert.equal(stopTmuxSession("proc-nopid"), false);

    process.env.FAKE_TMUX_LIST = "0::123";
    process.env.FAKE_TMUX_FAIL = "1";
    assert.equal(stopTmuxSession("proc-fail"), false);

    killTmuxServer();
    assert.match(readFileSync(log, "utf8"), /kill-server/);
  } finally {
    restoreEnv(saved);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("planOpenChat escolhe popup quando dentro do tmux", () => {
  const saved = snapshotEnv();
  const dir = mkdtempSync(join(tmpdir(), "subagents-tmux-plan-popup-"));
  try {
    clearEnv();
    const { bin } = setupFakeTmux(dir);
    process.env.TMUX = "/tmp/tmux-1000/default,123,0";
    const plan = planOpenChat("proc-a.b", { env: process.env });
    assert.equal(plan.kind, "popup");
    if (plan.kind === "popup") {
      assert.equal(plan.argv[0], bin);
      assert.equal(plan.argv[1], "display-popup");
      assert.ok(plan.argv.includes("90%"));
      assert.ok(plan.argv.includes("85%"));
      assert.match(plan.command, /attach-session' '-t' 'proc-a_b/);
      assert.match(plan.command, new RegExp(`-L' 'test-sock-${process.pid}'`));
    }
  } finally {
    restoreEnv(saved);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("planOpenChat escolhe terminal gráfico e escreve script de attach", () => {
  const saved = snapshotEnv();
  const dir = mkdtempSync(join(tmpdir(), "subagents-tmux-plan-term-"));
  try {
    clearEnv();
    process.env.PI_SUBAGENTS_TMUX_BIN = "/opt/bin/tmux";
    process.env.PI_SUBAGENTS_TMUX_SOCKET = "sock-x";

    const candidates: Array<[string, string[]]> = [
      ["ghostty", ["+new-window", "-e"]],
      ["foot", ["-e"]],
      ["alacritty", ["-e"]],
      ["kitty", []],
      ["wezterm", ["start", "--"]],
      ["gnome-terminal", ["--"]],
      ["x-terminal-emulator", ["-e"]],
    ];
    for (const [name, middle] of candidates) {
      const plan = planOpenChat("proc-a", {
        env: { ...process.env, TERM_PROGRAM: name === "ghostty" ? "ghostty" : "other" },
        findBinary: (candidate) => (candidate === name ? `/usr/bin/${name}` : null),
      });
      assert.equal(plan.kind, "terminal", name);
      if (plan.kind === "terminal") {
        assert.equal(plan.argv[0], `/usr/bin/${name}`);
        assert.deepEqual(plan.argv.slice(1, 1 + middle.length), middle);
        if (middle.length === 0) assert.equal(plan.argv[1], plan.scriptPath);
        else assert.equal(plan.argv[1 + middle.length], plan.scriptPath);
        const script = readFileSync(plan.scriptPath, "utf8");
        assert.match(script, /^#!\/bin\/sh\nexec /);
        assert.match(script, /'\/opt\/bin\/tmux' '-L' 'sock-x' 'attach-session' '-t' 'proc-a'/);
      }
    }

    const requested = planOpenChat("proc-b", {
      env: { ...process.env, PI_SUBAGENTS_TERMINAL: "myterm" },
      findBinary: (candidate) => (candidate === "myterm" ? "/usr/bin/myterm" : null),
    });
    assert.equal(requested.kind, "terminal");
    if (requested.kind === "terminal") {
      assert.deepEqual(requested.argv.slice(0, 2), ["/usr/bin/myterm", "-e"]);
    }

    const manual = planOpenChat("proc-c", {
      env: { ...process.env },
      findBinary: () => null,
    });
    assert.equal(manual.kind, "manual");
    assert.match(manual.error, /Nenhum terminal gráfico encontrado/);
    assert.match(manual.command, /attach-session' '-t' 'proc-c/);

    // Busca padrão via PATH encontra o terminal.
    const fakeBin = join(dir, "foot");
    writeFileSync(fakeBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const viaPath = planOpenChat("proc-d", {
      env: { ...process.env, PATH: dir },
    });
    assert.equal(viaPath.kind, "terminal");
    if (viaPath.kind === "terminal") assert.equal(viaPath.argv[0], fakeBin);
  } finally {
    restoreEnv(saved);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("openTmuxChat valida sessão, abre popup/terminal e trata manual", async () => {
  const saved = snapshotEnv();
  const dir = mkdtempSync(join(tmpdir(), "subagents-tmux-open-"));
  try {
    clearEnv();
    const { log } = setupFakeTmux(dir);
    process.env.FAKE_TMUX_LIST = "";
    assert.match(openTmuxChat("proc-x").error ?? "", /não está mais disponível/);
    process.env.FAKE_TMUX_LIST = "1::123";
    assert.match(openTmuxChat("proc-x").error ?? "", /não está mais disponível/);

    process.env.FAKE_TMUX_LIST = "0::123";
    process.env.TMUX = "/tmp/tmux-1000/default,1,0";
    const popup = openTmuxChat("proc-x");
    assert.equal(popup.ok, true);
    if (popup.ok) assert.equal(popup.mode, "popup");
    await waitFor(() => existsSync(log) && readFileSync(log, "utf8").includes("display-popup"));
    assert.match(readFileSync(log, "utf8"), /display-popup/);

    // terminal fake
    delete process.env.TMUX;
    const termLog = join(dir, "term.log");
    const term = join(dir, "ghostty");
    writeFileSync(
      term,
      `#!/bin/bash\nprintf '%s\\n' "$*" >> '${termLog}'\n`,
      "utf8",
    );
    chmodSync(term, 0o755);
    process.env.PI_SUBAGENTS_TERMINAL = term;
    const opened = openTmuxChat("proc-x");
    assert.equal(opened.ok, true);
    if (opened.ok) assert.equal(opened.mode, "terminal");
    await waitFor(() => existsSync(termLog));
    assert.match(readFileSync(termLog, "utf8"), /\+new-window -e/);

    // manual: sem terminal encontrado
    delete process.env.PI_SUBAGENTS_TERMINAL;
    const manual = openTmuxChat("proc-x", { env: { ...process.env }, findBinary: () => null });
    assert.equal(manual.ok, false);
    assert.match(manual.error ?? "", /Nenhum terminal gráfico/);

    // attachCommand direto
    assert.deepEqual(attachCommand("proc-x", { env: process.env }).slice(-2), [
      "-t",
      "proc-x",
    ]);
  } finally {
    restoreEnv(saved);
    rmSync(dir, { recursive: true, force: true });
  }
});
