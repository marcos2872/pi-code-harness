import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MAX_TRANSCRIPT_ENTRIES,
  MAX_TRANSCRIPT_TAIL_BYTES,
  createTranscriptReader,
  formatPanelElapsed,
  formatSessionEntry,
  readTranscript,
  sanitizeDisplayText,
  truncatePlain,
} from "./panel-core.ts";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "subagents-panel-core-"));
}

function line(obj: unknown): string {
  return JSON.stringify(obj) + "\n";
}

test("helpers puros: sanitização, truncamento e tempo", () => {
  assert.equal(sanitizeDisplayText("\x1b[31mred\x1b[0m\r\nlinha\x07"), "red\nlinha");
  assert.equal(sanitizeDisplayText("  a\r\n\r\nb  "), "a\n\nb");
  assert.equal(truncatePlain("abc", 5), "abc");
  assert.equal(truncatePlain("abcdef", 4), "abc…");
  assert.equal(truncatePlain("abc", 0), "");
  assert.equal(formatPanelElapsed(0), "00:00");
  assert.equal(formatPanelElapsed(59_999), "00:59");
  assert.equal(formatPanelElapsed(60_000), "01:00");
  assert.equal(formatPanelElapsed(3_600_000 + 5 * 60_000 + 7_000), "1:05:07");
});

test("formatSessionEntry cobre user, assistant, tool, erro e entradas ignoradas", () => {
  assert.equal(formatSessionEntry(null), null);
  assert.equal(formatSessionEntry([]), null);
  assert.equal(formatSessionEntry({ type: "custom" }), null);
  assert.equal(formatSessionEntry({ type: "message" }), null);
  assert.equal(formatSessionEntry({ type: "message", message: [] }), null);

  assert.deepEqual(
    formatSessionEntry({ type: "message", message: { role: "user", content: "  tarefa  " } }),
    { kind: "user", text: "tarefa" },
  );
  assert.deepEqual(
    formatSessionEntry({
      type: "message",
      message: { role: "user", content: [{ type: "image" }, { type: "text", text: "veja" }] },
    }),
    { kind: "user", text: "[imagem]\nveja" },
  );
  assert.equal(formatSessionEntry({ type: "message", message: { role: "user", content: "" } }), null);
  assert.equal(formatSessionEntry({ type: "message", message: { role: "system", content: "x" } }), null);

  assert.deepEqual(
    formatSessionEntry({
      type: "message",
      message: {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "segredo" },
          { type: "text", text: "\x1b[32mok\x1b[0m" },
          { type: "toolCall", name: "bash", arguments: { command: "ls -la\nsegunda" } },
          { type: "toolCall", name: "read", arguments: { path: "/tmp/a" } },
          { type: "toolCall", name: "custom", arguments: { foo: 1 } },
          { type: "toolCall" },
          { type: "image" },
        ],
      },
    }),
    {
      kind: "assistant",
      text: "ok\n⚙ bash · ls -la segunda\n⚙ read · /tmp/a\n⚙ custom · {\"foo\":1}\n⚙ tool\n[imagem]",
    },
  );
  assert.deepEqual(
    formatSessionEntry({
      type: "message",
      message: { role: "assistant", content: "texto direto" },
    }),
    { kind: "assistant", text: "texto direto" },
  );
  assert.equal(formatSessionEntry({ type: "message", message: { role: "assistant", content: [] } }), null);
  assert.deepEqual(
    formatSessionEntry({
      type: "message",
      message: {
        role: "assistant",
        stopReason: "error",
        errorMessage: "provider fora",
        content: [],
      },
    }),
    { kind: "system", text: "erro: provider fora", isError: true },
  );

  const toolResult = formatSessionEntry({
    type: "message",
    message: {
      role: "toolResult",
      toolName: "bash",
      isError: true,
      content: [{ type: "text", text: "l1\n\nl2\nl3\nl4\nlonga " + "x".repeat(300) }],
    },
  });
  assert.equal(toolResult?.kind, "tool");
  assert.equal(toolResult?.isError, true);
  assert.match(toolResult?.text ?? "", /^↳ bash · erro\nl1\nl2\nl3\n… \+2 linhas$/);
  assert.ok((toolResult?.text ?? "").length < 400);
  assert.deepEqual(
    formatSessionEntry({
      type: "message",
      message: { role: "toolResult", content: [] },
    }),
    { kind: "tool", text: "↳ tool · ok" },
  );
  assert.deepEqual(
    formatSessionEntry({ type: "compaction", summary: "resumo compacto" }),
    { kind: "system", text: "compactação: resumo compacto" },
  );
  assert.deepEqual(
    formatSessionEntry({ type: "branch_summary", summary: "" }),
    null,
  );
});

test("readTranscript trata arquivo ausente, criação, linhas parciais e JSON inválido", () => {
  const dir = tempDir();
  const file = join(dir, "session.jsonl");
  try {
    const reader = createTranscriptReader(file);
    assert.equal(readTranscript(reader), true);
    assert.equal(reader.missing, true);
    assert.equal(readTranscript(reader), false);
    assert.equal(reader.version, 1);

    writeFileSync(
      file,
      line({ type: "session", version: 3, id: "s1" }) +
        line({ type: "message", message: { role: "user", content: "primeira" } }),
      "utf8",
    );
    assert.equal(readTranscript(reader), true);
    assert.equal(reader.missing, false);
    assert.deepEqual(reader.entries, [{ kind: "user", text: "primeira" }]);

    const partial = JSON.stringify({
      type: "message",
      message: { role: "assistant", content: [{ type: "text", text: "resposta" }] },
    });
    const split = Math.floor(partial.length / 2);
    writeFileSync(file, partial.slice(0, split), { flag: "a" });
    assert.equal(readTranscript(reader), false);
    writeFileSync(file, partial.slice(split) + "\n{ quebrado\n", { flag: "a" });
    assert.equal(readTranscript(reader), true);
    assert.equal(reader.entries.length, 2);
    assert.deepEqual(reader.entries[1], { kind: "assistant", text: "resposta" });

    // linha vazia e JSON inválido são ignorados; próximo válido entra
    writeFileSync(
      file,
      "\n   \n{\"type\":\"message\",\"message\":{\"role\":\"user\",\"content\":\"final\"}}\n",
      { flag: "a" },
    );
    assert.equal(readTranscript(reader), true);
    assert.deepEqual(reader.entries.at(-1), { kind: "user", text: "final" });

    // truncamento do arquivo reinicia o leitor
    writeFileSync(file, line({ type: "message", message: { role: "user", content: "novo" } }));
    assert.equal(readTranscript(reader), true);
    assert.deepEqual(reader.entries, [{ kind: "user", text: "novo" }]);

    // arquivo removido
    rmSync(file);
    assert.equal(readTranscript(reader), true);
    assert.equal(reader.missing, true);
    assert.equal(readTranscript(reader), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readTranscript limita histórico e lê apenas o final em arquivos grandes", () => {
  const dir = tempDir();
  const file = join(dir, "big.jsonl");
  try {
    let content = line({ type: "session", version: 3, id: "big" });
    const total = 700;
    for (let i = 0; i < total; i++) {
      content += line({
        type: "message",
        message: { role: "user", content: `entrada-${i}-${"x".repeat(400)}` },
      });
    }
    assert.ok(content.length > MAX_TRANSCRIPT_TAIL_BYTES);
    const size = Buffer.byteLength(content);
    writeFileSync(file, content, "utf8");
    const reader = createTranscriptReader(file);
    assert.equal(readTranscript(reader), true);
    assert.equal(reader.entries.length, MAX_TRANSCRIPT_ENTRIES);
    assert.match(reader.entries.at(-1)?.text ?? "", /^entrada-\d+-/);
    assert.ok(reader.offset > size - MAX_TRANSCRIPT_TAIL_BYTES);
    assert.equal(readTranscript(reader), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readTranscript tolera arquivo grande sem newline no final e leitura limitada", () => {
  const dir = tempDir();
  const file = join(dir, "huge-line.jsonl");
  try {
    // Mais de 256 KiB em uma única linha, sem newline: o leitor não deve quebrar.
    writeFileSync(file, "x".repeat(MAX_TRANSCRIPT_TAIL_BYTES + 100), "utf8");
    const reader = createTranscriptReader(file);
    assert.equal(readTranscript(reader), true);
    assert.deepEqual(reader.entries, []);
    assert.equal(reader.offset, MAX_TRANSCRIPT_TAIL_BYTES + 100);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
