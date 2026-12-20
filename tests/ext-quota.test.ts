import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import quotaExtension from "../pi/extensions/quota.ts";
import { createCustomUiHarness, createFakePi } from "./helpers/extension-harness.ts";

const URL_COPILOT = "https://api.github.com/copilot_internal/user";
const URL_GO = "https://opencode.ai/zen/go/v1/usage";

const copilotBody = {
  copilot_plan: "pro",
  quota_snapshots: {
    premium_interactions: {
      entitlement: 300,
      remaining: 75,
      percent_remaining: 25,
      has_quota: true,
    },
    chat: { unlimited: true, has_quota: false },
  },
};

const goBody = {
  usage: {
    rolling: { status: "ok", percent: 4 },
    weekly: { status: "ok", percent: 25 },
    monthly: { status: "ok", percent: 66 },
  },
};

function jsonResponse(body: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => body };
}

async function withAuth(auth: unknown, fn: () => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "pi-code-quota-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  try {
    if (auth !== undefined) {
      const raw = typeof auth === "string" ? auth : JSON.stringify(auth);
      writeFileSync(join(dir, "auth.json"), raw);
    }
    await fn();
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  }
}

function installQuota() {
  const f = createFakePi();
  quotaExtension(f.pi);
  const command = f.commands.get("cota");
  assert.ok(command, "/cota command must be registered");
  return { f, command };
}

function mockFetch(
  handler: (url: string, init: any, call: number) => any,
) {
  const original = globalThis.fetch;
  const calls: Array<{ url: string; init: any }> = [];
  globalThis.fetch = (async (url: any, init: any) => {
    const call = calls.length;
    calls.push({ url: String(url), init });
    return handler(String(url), init, call);
  }) as any;
  return {
    calls,
    restore() {
      globalThis.fetch = original;
    },
  };
}

test("quota session_start fetches providers, updates status, and session_shutdown clears timer", async () => {
  await withAuth(
    {
      "github-copilot": { refresh: 123, access: "gh-token" },
      "opencode-go": { key: "go-key" },
    },
    async () => {
      const { f } = installQuota();
      const h = createCustomUiHarness();
      const mock = mockFetch((url) => {
        if (url === URL_COPILOT) return jsonResponse(copilotBody);
        if (url === URL_GO) return jsonResponse(goBody);
        throw new Error(`unexpected url ${url}`);
      });
      try {
        await f.handlers.session_start[0]({}, h.ctx);
        assert.equal(mock.calls.length, 2);
        const copilotCall = mock.calls.find((c) => c.url === URL_COPILOT)!;
        assert.equal(copilotCall.init.headers.authorization, "token gh-token");
        assert.equal(copilotCall.init.redirect, "error");
        const goCall = mock.calls.find((c) => c.url === URL_GO)!;
        assert.equal(goCall.init.headers.authorization, "Bearer go-key");
        assert.deepEqual(h.statuses.at(-1), ["cota", "Copilot 75% · Go 66%"]);
        assert.equal(h.widgets.length, 0);

        // A second session_start clears the previous timer before creating a new one.
        await f.handlers.session_start[0]({}, h.ctx);
        assert.equal(mock.calls.length, 4);
      } finally {
        // Always clear the interval even if an assertion failed.
        f.handlers.session_shutdown[0]();
        mock.restore();
      }
    },
  );
});

test("quota /cota filters, renders panel, reports warnings, and keeps stale values on failure", async () => {
  await withAuth(
    {
      "github-copilot": { refresh: "refresh-token" },
      "opencode-go": { key: "go-key" },
    },
    async () => {
      let failing = false;
      const mock = mockFetch((url) => {
        if (failing) return jsonResponse({ error: "down" }, false, 503);
        if (url === URL_COPILOT) return jsonResponse(copilotBody);
        if (url === URL_GO) return jsonResponse(goBody);
        throw new Error(`unexpected url ${url}`);
      });
      const { f, command } = installQuota();
      const h = createCustomUiHarness();
      try {
        await command.handler("", h.ctx);
        const firstPanel = h.widgets.at(-1)![1]!;
        assert.ok(firstPanel.includes("Copilot (pro): Premium 75% (225/300)"));
        assert.ok(firstPanel.includes("OpenCode Go: 5h 4% · 7d 25% · mês 66%"));
        assert.equal(h.notices.length, 0);

        await command.handler("copilot", h.ctx);
        const copilotPanel = h.widgets.at(-1)![1]!;
        assert.ok(copilotPanel.some((line) => line.startsWith("Copilot (pro):")));
        assert.ok(!copilotPanel.some((line) => line.includes("OpenCode Go")));

        await command.handler("open", h.ctx);
        const goPanel = h.widgets.at(-1)![1]!;
        assert.ok(goPanel.some((line) => line.startsWith("OpenCode Go:")));
        assert.ok(!goPanel.some((line) => line.includes("Copilot")));

        failing = true;
        await command.handler("does-not-exist", h.ctx);
        const stalePanel = h.widgets.at(-1)![1]!;
        assert.ok(stalePanel.some((line) => line.includes("valores antigos; a consulta falhou")));
        assert.ok(stalePanel.some((line) => line.startsWith("Copilot (pro):")));
        assert.ok(stalePanel.some((line) => line.includes("aviso: Copilot: HTTP 503")));
        assert.equal(h.notices.at(-1)![1], "warning");
        assert.match(h.notices.at(-1)![0], /Copilot: HTTP 503/);
        assert.match(h.notices.at(-1)![0], /OpenCode Go: HTTP 503/);

        await command.handler("fechar", h.ctx);
        assert.equal(h.widgets.at(-1)![0], "cota");
        assert.equal(h.widgets.at(-1)![1], undefined);
      } finally {
        mock.restore();
      }
    },
  );
});

test("quota handles missing auth, headless output, close and session start without UI", async () => {
  await withAuth(undefined, async () => {
    const mock = mockFetch(() => {
      throw new Error("should not fetch without credentials");
    });
    const { f, command } = installQuota();
    const h = createCustomUiHarness();
    try {
      await command.handler("", h.ctx);
      assert.equal(mock.calls.length, 0);
      const panel = h.widgets.at(-1)![1]!;
      assert.ok(panel.some((line) => line.includes("Sem credencial de Copilot ou OpenCode Go")));

      await command.handler("close", h.ctx);
      assert.equal(h.widgets.at(-1)![1], undefined);

      const headless = createCustomUiHarness({ hasUI: false });
      const originalStdout = process.stdout.write;
      const originalStderr = process.stderr.write;
      let stdout = "";
      let stderr = "";
      (process.stdout as any).write = (chunk: any) => {
        stdout += String(chunk);
        return true;
      };
      (process.stderr as any).write = (chunk: any) => {
        stderr += String(chunk);
        return true;
      };
      try {
        await command.handler("fechar", headless.ctx);
        assert.match(stdout, /Painel da cota não está aberto/);

        headless.ctx.mode = "json";
        await command.handler("", headless.ctx);
        assert.match(stderr, /Sem credencial de Copilot ou OpenCode Go/);

        await f.handlers.session_start[0]({}, headless.ctx);
        assert.equal(mock.calls.length, 0);
      } finally {
        process.stdout.write = originalStdout;
        process.stderr.write = originalStderr;
      }
    } finally {
      f.handlers.session_shutdown[0]();
      mock.restore();
    }
  });
});

test("quota normalizes thrown errors and skips overlapping refreshes while one is in flight", async () => {
  await withAuth(
    {
      "github-copilot": { access: "gh-token" },
      "opencode-go": { key: "go-key" },
    },
    async () => {
      const mock = mockFetch((url) => {
        if (url === URL_COPILOT) throw "network-down";
        throw new Error("go-down");
      });
      const { f, command } = installQuota();
      const h = createCustomUiHarness();
      try {
        await command.handler("", h.ctx);
        assert.equal(mock.calls.length, 2);
        const panel = h.widgets.at(-1)![1]!;
        assert.ok(panel.some((line) => line.includes("aviso: Copilot: network-down")));
        assert.ok(panel.some((line) => line.includes("aviso: OpenCode Go: go-down")));
        assert.equal(h.statuses.length, 0);
      } finally {
        mock.restore();
      }
    },
  );

  await withAuth(
    {
      "github-copilot": { access: "gh-token" },
      "opencode-go": { key: "go-key" },
    },
    async () => {
      let releaseGate!: () => void;
      const gate = new Promise<void>((resolve) => {
        releaseGate = resolve;
      });
      let startedResolve!: () => void;
      const started = new Promise<void>((resolve) => {
        startedResolve = resolve;
      });
      const mock = mockFetch(async (url) => {
        startedResolve();
        await gate;
        return url === URL_COPILOT ? jsonResponse(copilotBody) : jsonResponse(goBody);
      });
      const { command } = installQuota();
      const h = createCustomUiHarness();
      try {
        const first = command.handler("", h.ctx);
        await started;
        const second = command.handler("copilot", h.ctx);
        await second;
        releaseGate();
        await first;
        assert.equal(mock.calls.length, 2, "second overlapping /cota should reuse cached values");
        assert.equal(h.statuses.at(-1)?.[1], "Copilot 75% · Go 66%");
      } finally {
        releaseGate();
        mock.restore();
      }
    },
  );
});
