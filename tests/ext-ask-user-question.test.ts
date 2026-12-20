import test from "node:test";
import assert from "node:assert/strict";
import askUserQuestion from "../pi/extensions/ask-user-question.ts";
import {
  DOWN,
  ENTER,
  ESCAPE,
  SPACE,
  UP,
  createCustomUiHarness,
  createFakePi,
  fakeTheme,
} from "./helpers/extension-harness.ts";

function setup() {
  const f = createFakePi();
  askUserQuestion(f.pi);
  const tool = f.tools.get("ask_user_question");
  assert.ok(tool, "ask_user_question must be registered");
  return { f, tool };
}

function textOf(component: any, width = 80): string {
  return component.render(width).join("\n");
}

async function startExecute(tool: any, params: any, ctx: any, signal?: AbortSignal) {
  const promise = tool.execute("call-1", params, signal ?? new AbortController().signal, undefined, ctx);
  return promise;
}

test("ask_user_question text mode handles answer, empty answer, cancel and context title", async () => {
  const { tool } = setup();
  const h = createCustomUiHarness();

  h.setEditorResult("  hello world  ");
  const answered = await tool.execute(
    "1",
    { question: "What do you want?", details: "  Extra detail  " },
    new AbortController().signal,
    undefined,
    h.ctx,
  );
  assert.equal(h.editorTitles[0], "What do you want?\n\nExtra detail");
  assert.equal(answered.content[0].text, "User answered: hello world");
  assert.deepEqual(answered.details, {
    status: "answered",
    question: "What do you want?",
    context: "Extra detail",
    mode: "text",
    answers: [{ type: "text", label: "hello world", value: "hello world" }],
    message: undefined,
  });

  h.setEditorResult("   ");
  const empty = await tool.execute(
    "2",
    { question: "Say something" },
    new AbortController().signal,
    undefined,
    h.ctx,
  );
  assert.equal(h.editorTitles[1], "Say something");
  assert.equal(empty.content[0].text, "User submitted an empty response");
  assert.deepEqual(empty.details.answers, [{ type: "text", label: "", value: "" }]);

  h.setEditorResult(undefined);
  const cancelled = await tool.execute(
    "3",
    { question: "Cancel me", options: [{ label: "   " }] },
    new AbortController().signal,
    undefined,
    h.ctx,
  );
  assert.equal(cancelled.content[0].text, "User cancelled the question");
  assert.equal(cancelled.details.status, "cancelled");
  assert.equal(cancelled.details.mode, "text");
  assert.deepEqual(cancelled.details.answers, []);
});

test("ask_user_question handles abort and unavailable UI before opening custom UI", async () => {
  const { tool } = setup();
  const h = createCustomUiHarness({ hasUI: false });
  const aborted = new AbortController();
  aborted.abort();

  const cancelled = await startExecute(
    tool,
    { question: "Aborted?", options: [{ label: "Yes" }] },
    h.ctx,
    aborted.signal,
  );
  assert.equal(cancelled.content[0].text, "User cancelled the question");
  assert.equal(cancelled.details.status, "cancelled");
  assert.equal(cancelled.details.mode, "single-select");

  const unavailable = await tool.execute(
    "2",
    { question: "No UI?", options: [{ label: "A" }, { label: "B" }], multiSelect: true },
    new AbortController().signal,
    undefined,
    h.ctx,
  );
  assert.equal(unavailable.content[0].text, "ask_user_question requires interactive mode UI");
  assert.equal(unavailable.details.status, "unavailable");
  assert.equal(unavailable.details.mode, "multi-select");
  assert.equal(unavailable.details.message, "ask_user_question requires interactive mode UI");

  const emptyOptions = await tool.execute(
    "3",
    { question: "All filtered", options: [{ label: "" }] },
    new AbortController().signal,
    undefined,
    h.ctx,
  );
  assert.equal(emptyOptions.details.mode, "text");
});

test("ask_user_question single-select renders, navigates, edits Other and selects an option", async () => {
  const { tool } = setup();
  const h = createCustomUiHarness();

  const exec = startExecute(
    tool,
    {
      question: "Pick one",
      details: "Choose carefully",
      options: [
        { label: "  Alpha  ", value: "  a  ", description: "  first description  " },
        { label: "Beta" },
      ],
    },
    h.ctx,
  );
  const call = await h.waitForCustom();
  const component = call.component;

  const first = component.render(80);
  const cached = component.render(80);
  assert.equal(cached, first, "same width should use cached render lines");
  const narrow = component.render(28);
  assert.notEqual(narrow, first);
  component.invalidate();
  const rerendered = component.render(80);
  assert.notEqual(rerendered, first);
  const text = first.join("\n");
  assert.match(text, /Pick one/);
  assert.match(text, /Choose carefully/);
  assert.match(text, /1\. Alpha/);
  assert.match(text, /first description/);
  assert.match(text, /2\. Beta/);
  assert.match(text, /Other/);
  assert.match(text, /↑↓ navega/);

  component.handleInput(DOWN);
  component.handleInput(DOWN);
  component.handleInput(UP);
  component.handleInput(UP);
  component.handleInput(UP);
  component.handleInput(DOWN);
  component.handleInput(DOWN);
  component.handleInput(ENTER);
  assert.match(textOf(component), /Escreva sua resposta:/);
  component.handleInput(ESCAPE);
  assert.match(textOf(component), /↑↓ navega/);

  component.handleInput(ENTER);
  assert.match(textOf(component), /Escreva sua resposta:/);
  for (const ch of "custom answer") component.handleInput(ch);
  component.handleInput(ENTER);
  const result = await exec;
  assert.equal(result.content[0].text, "User selected: Other: custom answer");
  assert.deepEqual(result.details.answers, [
    { type: "other", label: "custom answer", value: "custom answer" },
  ]);

  const selectExec = startExecute(
    tool,
    { question: "Pick option", options: [{ label: "Other", value: "o" }, { label: "Second" }] },
    h.ctx,
  );
  const selectCall = await h.waitForCustom(1);
  assert.match(textOf(selectCall.component), /Other \(custom\)/);
  selectCall.component.handleInput(ENTER);
  const selected = await selectExec;
  assert.equal(selected.content[0].text, "User selected: 1. Other");
  assert.deepEqual(selected.details.answers, [{ type: "option", label: "Other", value: "o", index: 1 }]);

  const omittedValueExec = startExecute(
    tool,
    { question: "Only", options: [{ label: "Only" }] },
    h.ctx,
  );
  const omittedCall = await h.waitForCustom(2);
  omittedCall.component.handleInput(ENTER);
  const omitted = await omittedValueExec;
  assert.deepEqual(omitted.details.answers, [{ type: "option", label: "Only", value: "Only", index: 1 }]);

  const cancelExec = startExecute(
    tool,
    { question: "Cancel select", options: [{ label: "A" }] },
    h.ctx,
  );
  const cancelCall = await h.waitForCustom(3);
  cancelCall.component.handleInput(ESCAPE);
  const cancelled = await cancelExec;
  assert.equal(cancelled.content[0].text, "User cancelled the question");
  assert.equal(cancelled.details.status, "cancelled");
  assert.equal(cancelled.details.mode, "single-select");
});

test("ask_user_question multi-select toggles, edits Other, submits sorted and cancels", async () => {
  const { tool } = setup();
  const h = createCustomUiHarness();

  const exec = startExecute(
    tool,
    {
      question: "Pick many",
      details: "Select all that apply",
      multiSelect: true,
      options: [{ label: "Alpha", description: "alpha desc" }, { label: "Beta" }],
    },
    h.ctx,
  );
  const call = await h.waitForCustom();
  const component = call.component;
  const initial = textOf(component);
  assert.match(initial, /Pick many/);
  assert.match(initial, /Select all that apply/);
  assert.match(initial, /\[ \] 1\. Alpha/);
  assert.match(initial, /alpha desc/);
  assert.match(initial, /Escolha pelo menos uma resposta antes de enviar/);

  component.handleInput(ENTER); // select Alpha
  component.handleInput(DOWN);
  component.handleInput(SPACE); // select Beta
  assert.match(textOf(component), /\[x\] 2\. Beta/);
  component.handleInput(DOWN);
  component.handleInput(SPACE); // edit Other
  assert.match(textOf(component), /Escreva sua resposta:/);
  for (const ch of "x") component.handleInput(ch);
  component.handleInput(ENTER); // save Other
  const afterOther = textOf(component);
  assert.match(afterOther, /\[x\] .*Other — x/);
  assert.match(afterOther, /✓ Submit \(3 selected\)/);
  component.handleInput(DOWN);
  component.handleInput(SPACE); // focused Submit ignores space
  assert.equal(call.doneCalled, false);
  component.handleInput(ENTER); // submit
  const result = await exec;
  assert.equal(
    result.content[0].text,
    "User selected:\n- 1. Alpha\n- 2. Beta\n- Other: x",
  );
  assert.deepEqual(result.details.answers, [
    { type: "option", label: "Alpha", value: "Alpha", index: 1 },
    { type: "option", label: "Beta", value: "Beta", index: 2 },
    { type: "other", label: "x", value: "x" },
  ]);
  assert.equal(result.details.mode, "multi-select");

  // Deselect, cancel edit, empty submit, and edit with existing Other value.
  const second = startExecute(
    tool,
    { question: "Second multi", multiSelect: true, options: [{ label: "A" }] },
    h.ctx,
  );
  const secondCall = await h.waitForCustom(1);
  const comp2 = secondCall.component;
  comp2.handleInput(DOWN); // Other
  comp2.handleInput(SPACE); // enter edit
  comp2.handleInput(ESCAPE); // leave edit
  comp2.handleInput(DOWN); // Submit
  comp2.handleInput(ENTER); // submit with nothing selected: stays open
  assert.equal(secondCall.doneCalled, false);
  comp2.handleInput(UP); // Other
  comp2.handleInput(ENTER); // edit Other
  for (const ch of "q") comp2.handleInput(ch);
  comp2.handleInput(ENTER); // save Other
  comp2.handleInput(SPACE); // toggle Other off
  assert.doesNotMatch(textOf(comp2), /— q/);
  comp2.handleInput(SPACE); // edit Other again
  assert.match(textOf(comp2), /Escreva sua resposta:/);
  comp2.handleInput(ESCAPE);
  comp2.handleInput(ENTER); // edit Other with existing empty
  for (const ch of "q") comp2.handleInput(ch);
  comp2.handleInput(ENTER);
  comp2.handleInput(ENTER); // enter edit with existing q
  assert.match(textOf(comp2), /Escreva sua resposta:/);
  comp2.handleInput(ESCAPE); // retains q
  comp2.handleInput(UP); // A
  comp2.handleInput(SPACE); // select A
  comp2.handleInput(DOWN);
  comp2.handleInput(DOWN); // Submit
  comp2.handleInput(ENTER);
  const secondResult = await second;
  assert.deepEqual(secondResult.details.answers, [
    { type: "option", label: "A", value: "A", index: 1 },
    { type: "other", label: "q", value: "q" },
  ]);
  assert.equal(secondResult.content[0].text, "User selected:\n- 1. A\n- Other: q");

  const cancelExec = startExecute(
    tool,
    { question: "Cancel multi", multiSelect: true, options: [{ label: "A" }] },
    h.ctx,
  );
  const cancelCall = await h.waitForCustom(2);
  cancelCall.component.handleInput(ESCAPE);
  const cancelled = await cancelExec;
  assert.equal(cancelled.content[0].text, "User cancelled the question");
  assert.equal(cancelled.details.mode, "multi-select");
});

test("ask_user_question renderCall and renderResult cover all statuses and answer kinds", () => {
  const { tool } = setup();

  const callWithOptions = tool
    .renderCall(
      { question: "Q", multiSelect: true, options: [{ label: "A" }, { label: "Other" }] },
      fakeTheme,
    )
    .render(120)
    .join("\n");
  assert.match(callWithOptions, /ask_user_question/);
  assert.match(callWithOptions, /\[multi-select\]/);
  assert.match(callWithOptions, /Options: A, Other, Other \(custom\)/);

  const callPlain = tool.renderCall({ question: "Plain" }, fakeTheme).render(120).join("\n");
  assert.match(callPlain, /ask_user_question/);
  assert.doesNotMatch(callPlain, /Options:/);

  const noDetails = tool
    .renderResult({ content: [{ type: "text", text: "plain result" }] }, {}, fakeTheme)
    .render(120)
    .join("\n");
  assert.equal(noDetails.trim(), "plain result");

  const noDetailsEmpty = tool
    .renderResult({ content: [] }, {}, fakeTheme)
    .render(120)
    .join("\n");
  assert.equal(noDetailsEmpty.trim(), "");

  const cancelled = tool
    .renderResult(
      { content: [], details: { status: "cancelled", message: "User cancelled!" } },
      {},
      fakeTheme,
    )
    .render(120)
    .join("\n");
  assert.match(cancelled, /User cancelled!/);

  const cancelledDefault = tool
    .renderResult({ content: [], details: { status: "cancelled" } }, {}, fakeTheme)
    .render(120)
    .join("\n");
  assert.match(cancelledDefault, /Cancelled/);

  const unavailable = tool
    .renderResult(
      { content: [], details: { status: "unavailable", message: "No UI!" } },
      {},
      fakeTheme,
    )
    .render(120)
    .join("\n");
  assert.match(unavailable, /No UI!/);

  const unavailableDefault = tool
    .renderResult({ content: [], details: { status: "unavailable" } }, {}, fakeTheme)
    .render(120)
    .join("\n");
  assert.match(unavailableDefault, /unavailable/);

  const answered = tool
    .renderResult(
      {
        content: [],
        details: {
          status: "answered",
          answers: [
            { type: "text", label: "", value: "" },
            { type: "other", label: "custom", value: "custom" },
            { type: "option", label: "Alpha", value: "a", index: 2 },
          ],
        },
      },
      {},
      fakeTheme,
    )
    .render(120)
    .join("\n");
  assert.match(answered, /\(empty response\)/);
  assert.match(answered, /Other: custom/);
  assert.match(answered, /2\. Alpha/);
});
