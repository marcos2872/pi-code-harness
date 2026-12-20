import test from "node:test";
import assert from "node:assert/strict";
import { buildCompactionPrompt, compactWithClaudePrompt, extractSummaryText } from "../src/compaction-core.ts";

test("buildCompactionPrompt contains the nine Claude Code sections and preservation rules", () => {
  const prompt = buildCompactionPrompt({
    conversationText: "[User]: fix bug\n[Assistant]: done",
    previousSummary: "PREV_SUMMARY_MARKER",
    turnPrefixText: "TURN_PREFIX_MARKER",
    customInstructions: "CUSTOM_INSTRUCTION_MARKER",
  });
  for (let i = 1; i <= 9; i++) {
    assert.match(prompt, new RegExp(`\\n${i}\\. `), `missing section ${i}`);
  }
  assert.match(prompt, /Primary Request and Intent/);
  assert.match(prompt, /All user messages/);
  assert.match(prompt, /Optional Next Step/);
  assert.match(prompt, /MUST be preserved verbatim/);
  assert.match(prompt, /PREV_SUMMARY_MARKER/);
  assert.match(prompt, /TURN_PREFIX_MARKER/);
  assert.match(prompt, /CUSTOM_INSTRUCTION_MARKER/);
  assert.match(prompt, /Additional instructions for this summary/);
  assert.match(prompt, /fix bug/);
});

test("extractSummaryText joins text blocks", () => {
  assert.equal(extractSummaryText({ content: [{ type: "text", text: "a" }, { type: "image" }, { type: "text", text: "b" }] }), "a\nb");
  assert.equal(extractSummaryText({}), "");
});

test("compactWithClaudePrompt builds compaction and falls back undefined on error/empty", async () => {
  const deps = {
    convertToLlm: (x: any[]) => x,
    serializeConversation: (x: any[]) => x.map((m) => m.text).join("\n"),
  };
  let captured: any;
  const event: any = {
    signal: new AbortController().signal,
    preparation: {
      messagesToSummarize: [{ text: "user asked X" }],
      turnPrefixMessages: [{ text: "prefix part" }],
      previousSummary: "prev",
      firstKeptEntryId: "e4",
      tokensBefore: 1200,
    },
    customInstructions: "Focus on API changes",
  };
  const ctxOk: any = {
    model: { provider: "p", id: "m" },
    modelRegistry: {
      complete: async (_model: any, context: any, options: any) => {
        captured = { context, options };
        return { content: [{ type: "text", text: "§1 Summary text" }], usage: { input: 10, output: 5 } };
      },
    },
  };
  const result = await compactWithClaudePrompt(event, ctxOk, deps);
  assert.equal(result.compaction.summary, "§1 Summary text");
  assert.equal(result.compaction.firstKeptEntryId, "e4");
  assert.equal(result.compaction.tokensBefore, 1200);
  assert.deepEqual(result.compaction.usage, { input: 10, output: 5 });
  assert.match(captured.context.messages[0].content[0].text, /user asked X/);
  assert.match(captured.context.messages[0].content[0].text, /prefix part/);
  assert.match(captured.context.messages[0].content[0].text, /Focus on API changes/);

  const ctxFail: any = {
    model: { provider: "p", id: "m" },
    modelRegistry: { complete: async () => { throw new Error("boom"); } },
  };
  assert.equal(await compactWithClaudePrompt(event, ctxFail, deps), undefined);
  const ctxEmpty: any = {
    model: { provider: "p", id: "m" },
    modelRegistry: { complete: async () => ({ content: [] }) },
  };
  assert.equal(await compactWithClaudePrompt(event, ctxEmpty, deps), undefined);
});
