import test from "node:test"
import assert from "node:assert/strict"
import { createFakeChrome, makeCtx } from "./helpers-tools"
import { createBridge } from "./helpers-bridge"

const chrome = createFakeChrome()
;(globalThis as any).chrome = chrome
const bridge = createBridge(chrome)

const { pageTools } = await import("../src/background/tools/page")

test.beforeEach(() => {
  bridge.reset()
  chrome.tabs.get = async (id: number) => ({ id, title: "Example", url: "https://example.test/" })
})

test("read_page renders the main frame tree and tab context", async () => {
  bridge.setMain({
    generate: () => ({
      pageContent: '[ref_1] button "Save"',
      viewport: { width: 1024, height: 768 },
      count: 3,
      url: "https://example.test/",
    }),
  })
  const { ctx, calls } = makeCtx({
    tabs: {
      resolveTab: async () => ({ tabId: 7, groupId: 1 }),
      snapshot: async () => ({
        groupId: 1,
        mainTabId: 7,
        tabs: [{ id: 7, title: "Example", url: "https://example.test/", active: true }],
      }),
    },
  })
  const result = await pageTools.read_page({ filter: "interactive", depth: 5 }, ctx)
  assert.match(result.content, /\[ref_1\] button "Save"/)
  assert.match(result.content, /Viewport: 1024x768/)
  assert.match(result.content, /"currentTabId": 7/)
  assert.match(result.content, /"tabGroupId": 1/)
  assert.equal(result.metadata?.count, 3)
  assert.equal(result.metadata?.frames, 1)
  assert.equal(calls.indicator[0][1], "reading the page")
  assert.equal(calls.indicator[0][2], true)
  assert.equal(calls.hideIndicator[0], 7)
  assert.deepEqual(bridge.state.executeCalls[0].args, [
    "generate",
    [{ filter: "interactive", depth: 5, refId: undefined, maxChars: undefined, includeHidden: undefined }],
  ])
})

test("read_page reports empty trees and truncates long output", async () => {
  bridge.setMain({
    generate: () => ({
      pageContent: "   ",
      viewport: { width: 800, height: 600 },
      count: 0,
      url: "https://example.test/",
    }),
  })
  const { ctx } = makeCtx()
  const empty = await pageTools.read_page({}, ctx)
  assert.match(empty.content, /No accessible elements found\./)
  assert.match(empty.content, /Viewport: 800x600/)
  assert.equal(empty.metadata?.count, 0)
  assert.equal(empty.metadata?.frames, 1)

  bridge.setMain({
    generate: () => ({
      pageContent: `${"x".repeat(60_000)}`,
      viewport: { width: 800, height: 600 },
      count: 1,
      url: "https://example.test/",
    }),
  })
  const long = await pageTools.read_page({}, makeCtx().ctx)
  assert.match(long.content, /\[output truncated at 50000 characters\]/)
})

test("read_page with all frames combined, empty and truncated", async () => {
  bridge.setFrame(2, {
    generate: () => ({
      pageContent: '[ref_2] link "Child"',
      viewport: { width: 100, height: 100 },
      count: 1,
      url: "https://child.test/",
    }),
  })
  bridge.setMain({
    generate: () => ({
      pageContent: '[ref_1] button "Main"',
      viewport: { width: 800, height: 600 },
      count: 2,
      url: "https://example.test/",
    }),
  })
  const { ctx, calls } = makeCtx()
  const all = await pageTools.read_page({ frames: "all" }, ctx)
  assert.match(all.content, /Frames read: 2/)
  assert.match(all.content, /\[frame 2: https:\/\/child\.test\/\]/)
  assert.match(all.content, /\[f2_ref_2\] link "Child"/)
  assert.equal(all.metadata?.count, 3)
  assert.equal(all.metadata?.frames, 2)
  assert.equal(calls.indicator[0][1], "reading the page (all frames)")

  bridge.state.frameApis = {}
  bridge.setMain({
    generate: () => ({
      pageContent: "  ",
      viewport: { width: 1, height: 1 },
      count: 0,
      url: "https://example.test/",
    }),
  })
  const empty = await pageTools.read_page({ all_frames: true }, makeCtx().ctx)
  assert.match(empty.content, /No accessible elements found in 1 frame\(s\)\./)
  assert.equal(empty.metadata?.count, 0)

  bridge.setFrame(1, {
    generate: () => ({
      pageContent: "a".repeat(60_000),
      viewport: { width: 1, height: 1 },
      count: 1,
      url: "https://example.test/",
    }),
  })
  bridge.setMain({
    generate: () => ({
      pageContent: "main",
      viewport: { width: 1, height: 1 },
      count: 1,
      url: "https://example.test/",
    }),
  })
  const long = await pageTools.read_page({ allFrames: true }, makeCtx().ctx)
  assert.match(long.content, /\[output truncated at 50000 characters\]/)
})

test("find validates query, clamps max results and formats matches", async () => {
  await assert.rejects(() => pageTools.find({}, makeCtx().ctx), /Missing required parameter: query\./)

  let requestedMax = -1
  bridge.setMain({
    find: (query: string, max: number) => {
      requestedMax = max
      return [
        {
          ref: "ref_1",
          role: "button",
          name: "Save",
          tag: "button",
          type: "submit",
          disabled: true,
          rect: { x: 0, y: 0, width: 1, height: 1 },
        },
        { ref: "ref_2", role: "link", name: "", tag: "a", rect: { x: 0, y: 0, width: 1, height: 1 } },
      ]
    },
  })
  const result = await pageTools.find({ query: "save", max_results: 1 }, makeCtx().ctx)
  assert.equal(requestedMax, 1)
  assert.match(result.content, /Found 1 element\(s\) for "save":/)
  assert.match(result.content, /- ref_1: button "Save" \(submit\) \(disabled\)/)
  assert.equal(result.metadata?.count, 1)

  const second = await pageTools.find({ query: "link", max_results: 999 }, makeCtx().ctx)
  assert.equal(requestedMax, 50)
  assert.match(second.content, /- ref_2: link/)

  const defaulted = await pageTools.find({ query: "save" }, makeCtx().ctx)
  assert.equal(requestedMax, 20)

  bridge.setMain({ find: () => [] })
  const none = await pageTools.find({ query: "missing" }, makeCtx().ctx)
  assert.match(none.content, /No elements found for "missing"\./)
})

test("find across all frames notes the frame scope", async () => {
  bridge.setFrame(3, {
    find: () => [
      { ref: "ref_4", role: "link", name: "Child", tag: "a", rect: { x: 0, y: 0, width: 1, height: 1 } },
    ],
  })
  bridge.setMain({
    find: () => [
      { ref: "ref_1", role: "button", name: "Main", tag: "button", rect: { x: 0, y: 0, width: 1, height: 1 } },
    ],
  })
  const result = await pageTools.find({ query: "main", frames: "all" }, makeCtx().ctx)
  assert.match(result.content, /across all frames/)
  assert.match(result.content, /f3_ref_4/)
  assert.equal(result.metadata?.count, 2)
})

test("get_page_text extracts text, clamps max chars and reports metadata", async () => {
  let requestedMax = 0
  bridge.setMain({
    pageText: (max: number) => {
      requestedMax = max
      return {
        text: "hello world",
        title: "Example",
        url: "https://example.test/",
        source: "main",
      }
    },
  })
  const result = await pageTools.get_page_text({}, makeCtx().ctx)
  assert.equal(requestedMax, 50_000)
  assert.match(result.content, /Title: Example/)
  assert.match(result.content, /URL: https:\/\/example\.test\//)
  assert.match(result.content, /Source: <main>/)
  assert.match(result.content, /hello world/)
  assert.deepEqual(result.metadata, { source: "main", frames: "main" })

  await pageTools.get_page_text({ max_chars: 1 }, makeCtx().ctx)
  assert.equal(requestedMax, 1000)
  await pageTools.get_page_text({ max_chars: 999_999 }, makeCtx().ctx)
  assert.equal(requestedMax, 200_000)
})

test("get_page_text handles all frames and empty text", async () => {
  bridge.setFrame(0, {
    pageText: () => ({ text: "main", title: "Main", url: "https://main.test/", source: "main" }),
  })
  bridge.setFrame(2, {
    pageText: () => ({ text: "extra", title: "F", url: "https://f.test/", source: "body" }),
  })
  const result = await pageTools.get_page_text({ frames: "all", max_chars: 1000 }, makeCtx().ctx)
  assert.match(result.content, /main\n\n---\n\n\[frame 2: https:\/\/f\.test\/\]\nextra/)
  assert.deepEqual(result.metadata, { source: "main", frames: "all" })

  bridge.state.frameApis = {}
  bridge.setMain({
    pageText: () => ({ text: "   ", title: "", url: "", source: "body" }),
  })
  await assert.rejects(() => pageTools.get_page_text({}, makeCtx().ctx), /The page has no readable text\./)
})

test("get_page_text truncates to max chars", async () => {
  bridge.setMain({
    pageText: () => ({
      text: `line\n${"y".repeat(2000)}`,
      title: "T",
      url: "https://t.test/",
      source: "body",
    }),
  })
  const result = await pageTools.get_page_text({ max_chars: 1000 }, makeCtx().ctx)
  assert.match(result.content, /\[output truncated at 1000 characters\]/)
})

test("form_input validates, asks with the tab context and applies the value", async () => {
  await assert.rejects(() => pageTools.form_input({}, makeCtx().ctx), /Missing required parameter: ref\./)

  bridge.setMain({ setValue: () => ({ ok: true }) })
  const asked: any[] = []
  const { ctx, calls } = makeCtx({
    ask: async (input: any) => {
      asked.push(input)
      return true
    },
  })
  const result = await pageTools.form_input({ ref: "ref_4", value: 42 }, ctx)
  assert.match(result.content, /Field ref_4 filled\./)
  assert.deepEqual(result.metadata, { ref: "ref_4" })
  assert.equal(asked[0].kind, "action")
  assert.equal(asked[0].tool, "form_input")
  assert.equal(asked[0].title, "Fill field ref_4")
  assert.equal(asked[0].detail, "Example")
  assert.equal(asked[0].url, "https://example.test/")
  assert.equal(asked[0].text, "42")
  assert.equal(calls.indicator[0][1], "Filling ref_4")
  assert.deepEqual(bridge.state.executeCalls[0].args, ["setValue", ["ref_4", "42"]])

  await pageTools.form_input({ ref: "ref_4", value: true }, makeCtx({ tab: undefined }).ctx)
  await pageTools.form_input({ ref: "ref_4" }, makeCtx().ctx)

  const denied = await pageTools.form_input(
    { ref: "ref_4", value: "x" },
    makeCtx({ ask: async () => false }).ctx,
  )
  assert.match(denied.content, /Fill denied by the user\./)
})

test("form_input handles missing tabs and bridge errors", async () => {
  bridge.setMain({ setValue: () => ({ ok: true }) })
  chrome.tabs.get = async () => {
    throw new Error("gone")
  }
  let asked: any
  const fallbackAsk = await pageTools.form_input(
    { ref: "ref_1", value: "abc" },
    makeCtx({
      ask: async (input: any) => {
        asked = input
        return true
      },
    }).ctx,
  )
  assert.match(fallbackAsk.content, /Field ref_1 filled/)
  assert.equal(asked.detail, undefined)
  assert.equal(asked.url, undefined)

  chrome.tabs.get = async (id: number) => ({ id, title: "Example", url: "https://example.test/" })
  bridge.setMain({ setValue: () => ({ ok: false, error: "Element is disabled." }) })
  await assert.rejects(
    () => pageTools.form_input({ ref: "ref_1", value: "x" }, makeCtx().ctx),
    /Element is disabled\./,
  )
  bridge.setMain({ setValue: () => ({ ok: false }) })
  await assert.rejects(
    () => pageTools.form_input({ ref: "ref_1", value: "x" }, makeCtx().ctx),
    /Failed to fill the field\./,
  )
})

test("form_input sends long values truncated to 2000 characters", async () => {
  bridge.setMain({ setValue: () => ({ ok: true }) })
  let asked: any
  await pageTools.form_input(
    { ref: "ref_1", value: "z".repeat(2500) },
    makeCtx({
      ask: async (input: any) => {
        asked = input
        return true
      },
    }).ctx,
  )
  assert.equal(asked.text.length, 2000)
})
