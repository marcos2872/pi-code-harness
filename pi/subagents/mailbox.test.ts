import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const mailbox = (await import("./mailbox.ts")).default;

function withFakeInterval<T>(run: (tick: () => Promise<void>) => Promise<T>): Promise<T> {
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;
  let callback: (() => unknown) | undefined;
  let cleared = false;
  (globalThis as any).setInterval = ((fn: () => unknown) => {
    callback = fn;
    return 42 as any;
  }) as typeof setInterval;
  (globalThis as any).clearInterval = (() => {
    cleared = true;
  }) as typeof clearInterval;
  const tick = async () => {
    if (!callback) throw new Error("interval not registered");
    await callback();
    await new Promise((resolve) => setImmediate(resolve));
  };
  return run(tick).finally(() => {
    globalThis.setInterval = realSetInterval;
    globalThis.clearInterval = realClearInterval;
    if (cleared) callback = undefined;
  });
}

test("mailbox sem PI_SUBAGENT_INBOX não registra timer", () => {
  const prev = process.env.PI_SUBAGENT_INBOX;
  delete process.env.PI_SUBAGENT_INBOX;
  try {
    let handlers = 0;
    mailbox({ on: () => { handlers += 1; }, sendUserMessage: async () => {} } as any);
    assert.equal(handlers, 0);
  } finally {
    if (prev !== undefined) process.env.PI_SUBAGENT_INBOX = prev;
  }
});

test("mailbox entrega mensagens, limpa vazias/inválidas e limpa timer no shutdown", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-mailbox-"));
  const prev = process.env.PI_SUBAGENT_INBOX;
  process.env.PI_SUBAGENT_INBOX = dir;
  try {
    await withFakeInterval(async (tick) => {
      const delivered: Array<{ text: string; opts?: unknown }> = [];
      let steerThrows = true;
      const handlers = new Map<string, () => void>();
      const pi = {
        on: (event: string, handler: () => void) => {
          handlers.set(event, handler);
        },
        sendUserMessage: async (text: string, opts?: unknown) => {
          if (opts && steerThrows) {
            steerThrows = false;
            throw new Error("busy");
          }
          delivered.push({ text, opts });
        },
      };
      mailbox(pi as any);
      assert.ok(existsSync(dir));

      // JSON inválido: ignorado e mantido para o próximo ciclo.
      writeFileSync(join(dir, "01-parcial.json"), "{");
      // Texto vazio: removido sem entregar.
      writeFileSync(join(dir, "02-vazio.json"), JSON.stringify({ text: "   " }));
      // Mensagem válida: primeiro steer falha, cai para envio simples.
      writeFileSync(join(dir, "03-msg.json"), JSON.stringify({ text: " ola " }));
      await tick();
      assert.deepEqual(delivered, [{ text: "ola", opts: undefined }]);
      assert.equal(existsSync(join(dir, "03-msg.json")), false);
      assert.equal(existsSync(join(dir, "02-vazio.json")), false);
      assert.equal(existsSync(join(dir, "01-parcial.json")), true);

      // Repetir o ciclo não reentrega arquivos já entregues/removidos.
      await tick();
      assert.equal(delivered.length, 1);

      // Arquivo cujo envio falha nas duas tentativas permanece.
      writeFileSync(join(dir, "04-falha.json"), JSON.stringify({ text: "retry" }));
      const original = pi.sendUserMessage;
      pi.sendUserMessage = async () => {
        throw new Error("fail");
      };
      await tick();
      assert.equal(existsSync(join(dir, "04-falha.json")), true);
      pi.sendUserMessage = original;

      // Conteúdo inválido no JSON é ignorado.
      writeFileSync(join(dir, "05-semtexto.json"), JSON.stringify({}));
      await tick();
      assert.equal(existsSync(join(dir, "05-semtexto.json")), false);

      // Shutdown limpa o intervalo.
      handlers.get("session_shutdown")?.();
    });
  } finally {
    if (prev === undefined) delete process.env.PI_SUBAGENT_INBOX;
    else process.env.PI_SUBAGENT_INBOX = prev;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("mailbox lida com erro ao listar diretório", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-mailbox-err-"));
  const prev = process.env.PI_SUBAGENT_INBOX;
  process.env.PI_SUBAGENT_INBOX = join(dir, "nao-existe");
  try {
    await withFakeInterval(async (tick) => {
      const pi = { on: () => {}, sendUserMessage: async () => {} };
      mailbox(pi as any);
      // Removemos o diretório criado para forçar erro de readdirSync.
      rmSync(join(dir, "nao-existe"), { recursive: true, force: true });
      await tick();
    });
  } finally {
    if (prev === undefined) delete process.env.PI_SUBAGENT_INBOX;
    else process.env.PI_SUBAGENT_INBOX = prev;
    rmSync(dir, { recursive: true, force: true });
  }
});
