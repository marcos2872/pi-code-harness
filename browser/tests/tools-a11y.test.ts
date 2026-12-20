import test from "node:test"
import assert from "node:assert/strict"
import { createFakeChrome } from "./helpers-tools"

const chrome = createFakeChrome()
;(globalThis as any).chrome = chrome

const a11y = await import("../src/background/tools/a11y")

// Bridge simulation: `executeScript` invokes the serialized function against
// a fake `window.__piA11y`, so the real bridge code in a11y.ts is exercised.
let frameApis: Record<number, Record<string, Function> | undefined> = {}
let afterInjectApis: Record<number, Record<string, Function> | undefined> | undefined
let executeCalls: any[] = []
let injectCalls: any[] = []
let throwOnExecute: ((options: any) => void) | null = null
let throwOnInject = false
let overrideTab: any = { id: 1, url: "https://example.test/", title: "Example" }

function resetBridge() {
  frameApis = {}
  afterInjectApis = undefined
  executeCalls = []
  injectCalls = []
  throwOnExecute = null
  throwOnInject = false
  overrideTab = { id: 1, url: "https://example.test/", title: "Example" }
  chrome.tabs.get = async (id: number) => ({ ...overrideTab, id })
  chrome.scripting.executeScript = async (options: any) => {
    executeCalls.push(options)
    if (throwOnExecute) throwOnExecute(options)
    if (options.files) {
      injectCalls.push(options)
      if (throwOnInject) throw new Error("Cannot access contents of the page")
      if (afterInjectApis) {
        frameApis = afterInjectApis
        afterInjectApis = undefined
      }
      return []
    }
    const run = (frameId: number) => {
      const api = frameApis[frameId]
      ;(globalThis as any).window = api ? { __piA11y: api } : {}
      return options.func(...(options.args ?? []))
    }
    if (options.target?.allFrames) {
      return Object.entries(frameApis).map(([key]) => {
        const frameId = Number(key)
        return { frameId, result: run(frameId) }
      })
    }
    const frameId = options.target?.frameIds?.[0] ?? 0
    return [{ frameId, result: run(frameId) }]
  }
}

function setMain(api: Record<string, Function> | undefined) {
  frameApis[0] = api
}

test.beforeEach(resetBridge)

test("parseRef, isMainFrameRef and frameTarget handle iframe prefixes", () => {
  assert.deepEqual(a11y.parseRef("ref_12"), { frameId: 0, localRef: "ref_12" })
  assert.deepEqual(a11y.parseRef("f7_ref_12"), { frameId: 7, localRef: "ref_12" })
  assert.deepEqual(a11y.parseRef("f7_ref_12_x"), { frameId: 0, localRef: "f7_ref_12_x" })
  assert.equal(a11y.isMainFrameRef("ref_1"), true)
  assert.equal(a11y.isMainFrameRef("f2_ref_1"), false)
  assert.deepEqual(a11y.frameTarget(5, 0), { tabId: 5, frameIds: [0] })
  assert.deepEqual(a11y.frameTarget(5, 9), { tabId: 5, frameIds: [9] })
})

test("assertScriptable accepts http(s) and file tabs and rejects others", async () => {
  chrome.tabs.get = async () => ({ url: "https://example.test/x" })
  await assert.doesNotReject(() => a11y.assertScriptable(1))
  chrome.tabs.get = async () => ({ url: "http://example.test/x" })
  await assert.doesNotReject(() => a11y.assertScriptable(1))
  chrome.tabs.get = async () => ({ url: "file:///tmp/a.html" })
  await assert.doesNotReject(() => a11y.assertScriptable(1))
  chrome.tabs.get = async () => ({ url: "chrome://extensions" })
  await assert.rejects(
    () => a11y.assertScriptable(1),
    /The tab is at "chrome:\/\/extensions"\. Use the navigate tool/,
  )
  chrome.tabs.get = async () => {
    throw new Error("no tab")
  }
  await assert.rejects(() => a11y.assertScriptable(1), /The tab is at "no URL"\. Use the navigate tool/)
})

test("generateTree calls the bridge with frame target and options", async () => {
  const options = { filter: "interactive" as const, depth: 4 }
  let seen: unknown
  const result = {
    pageContent: "[ref_1] button",
    viewport: { width: 800, height: 600 },
    count: 1,
    url: "https://example.test/",
  }
  setMain({
    generate: (opts: unknown) => {
      seen = opts
      return result
    },
  })
  assert.deepEqual(await a11y.generateTree(9, 0, options), result)
  assert.deepEqual(seen, options)
  assert.deepEqual(executeCalls[0].target, { tabId: 9, frameIds: [0] })
  assert.deepEqual(executeCalls[0].args, ["generate", [options]])
})

test("call injects the content script when the bridge is missing and retries", async () => {
  afterInjectApis = {
    0: { generate: () => ({ pageContent: "ok", viewport: { width: 1, height: 1 }, count: 1, url: "" }) },
  }
  const result = await a11y.generateTree(4, 0, {})
  assert.equal(result.pageContent, "ok")
  assert.equal(injectCalls.length, 1)
  assert.equal(injectCalls[0].files[0], "assets/content.js")
  assert.deepEqual(injectCalls[0].target, { tabId: 4, frameIds: [0] })
  assert.equal(executeCalls.length, 3)
  assert.equal(executeCalls[1].files[0], "assets/content.js")
  assert.equal(executeCalls[2].files, undefined)
})

test("call reports prepare errors when the bridge stays missing", async () => {
  setMain(undefined)
  await assert.rejects(() => a11y.generateTree(4, 0, {}), /Could not prepare the page\./)
  await assert.rejects(() => a11y.generateTree(4, 8, {}), /Could not prepare frame 8\./)
})

test("call maps accessibility errors to prepare errors", async () => {
  setMain({
    generate: () => {
      throw new Error("No frame with id 3 in tab")
    },
  })
  await assert.rejects(
    () => a11y.generateTree(4, 0, {}),
    /Could not prepare the page\. Reload the tab/,
  )
  await assert.rejects(
    () => a11y.generateTree(4, 3, {}),
    /Could not prepare frame 3\./,
  )
  // When the tab itself isn't scriptable the more accurate navigate message wins.
  overrideTab = { id: 4, url: "about:blank" }
  await assert.rejects(
    () => a11y.generateTree(4, 0, {}),
    /The tab is at "about:blank"\. Use the navigate tool/,
  )
})

test("call passes through unknown errors and rejects missing data", async () => {
  setMain({
    generate: () => {
      throw new Error("boom")
    },
  })
  await assert.rejects(() => a11y.generateTree(4, 0, {}), /^Error: boom$/)
  setMain({ generate: () => undefined })
  await assert.rejects(() => a11y.generateTree(4, 0, {}), /The page returned no data\./)
})

test("resolveRef rejects iframe refs before calling the page", async () => {
  await assert.rejects(
    () => a11y.resolveRef(1, "f3_ref_2"),
    /Ref f3_ref_2 is inside an iframe and has no coordinates in the main frame/,
  )
  assert.equal(executeCalls.length, 0)
  const element = {
    ref: "ref_2",
    role: "button",
    name: "Go",
    tag: "button",
    rect: { x: 0, y: 0, width: 10, height: 10 },
    x: 5,
    y: 5,
  }
  setMain({ resolve: (ref: string) => (ref === "ref_2" ? element : null) })
  assert.deepEqual(await a11y.resolveRef(1, "ref_2"), element)
  assert.equal(await a11y.resolveRef(1, "ref_9"), null)
})

test("find, setValue and action helpers forward local refs to the right frame", async () => {
  const calls: Array<{ frame: number; fn: string; args: unknown[] }> = []
  const mk = (frame: number) => ({
    find: (query: string, max: number) => {
      calls.push({ frame, fn: "find", args: [query, max] })
      return [{ ref: "ref_1", role: "button", name: query, tag: "button", rect: { x: 0, y: 0, width: 1, height: 1 } }]
    },
    setValue: (ref: string, value: string) => {
      calls.push({ frame, fn: "setValue", args: [ref, value] })
      return { ok: true }
    },
    clickRef: (ref: string) => {
      calls.push({ frame, fn: "clickRef", args: [ref] })
      return { ok: true }
    },
    hoverRef: (ref: string) => {
      calls.push({ frame, fn: "hoverRef", args: [ref] })
      return { ok: true }
    },
    scrollRef: (ref: string) => {
      calls.push({ frame, fn: "scrollRef", args: [ref] })
      return { ok: true }
    },
    focusRef: (ref: string) => {
      calls.push({ frame, fn: "focusRef", args: [ref] })
      return { ok: true }
    },
    uploadFiles: (ref: string, files: unknown) => {
      calls.push({ frame, fn: "uploadFiles", args: [ref, files] })
      return { ok: true, target: "input" }
    },
    pageText: (max: number) => {
      calls.push({ frame, fn: "pageText", args: [max] })
      return { text: "hello", title: "T", url: "https://example.test/", source: "body" }
    },
  })
  frameApis[0] = mk(0)
  frameApis[3] = mk(3)

  const found = await a11y.findElements(2, 0, "submit", 5)
  assert.equal(found.length, 1)
  assert.deepEqual(await a11y.setValue(2, "ref_1", "v"), { ok: true })
  assert.deepEqual(await a11y.clickRef(2, "ref_1"), { ok: true })
  assert.deepEqual(await a11y.hoverRef(2, "f3_ref_2"), { ok: true })
  assert.deepEqual(await a11y.scrollRef(2, "ref_1"), { ok: true })
  assert.deepEqual(await a11y.focusRef(2, "f3_ref_2"), { ok: true })
  const files = [{ data: "AAAA", name: "a.png" }]
  assert.deepEqual(await a11y.uploadFiles(2, "f3_ref_2", files), { ok: true, target: "input" })
  const text = await a11y.pageText(2, 0, 1234)
  assert.equal(text.text, "hello")

  assert.deepEqual(calls, [
    { frame: 0, fn: "find", args: ["submit", 5] },
    { frame: 0, fn: "setValue", args: ["ref_1", "v"] },
    { frame: 0, fn: "clickRef", args: ["ref_1"] },
    { frame: 3, fn: "hoverRef", args: ["ref_2"] },
    { frame: 0, fn: "scrollRef", args: ["ref_1"] },
    { frame: 3, fn: "focusRef", args: ["ref_2"] },
    { frame: 3, fn: "uploadFiles", args: ["ref_2", files] },
    { frame: 0, fn: "pageText", args: [1234] },
  ])
  const targets = executeCalls.map((call) => call.target.frameIds[0])
  assert.deepEqual(targets, [0, 0, 0, 3, 0, 3, 3, 0])
})

test("allFrames helpers combine, sort and prefix iframe content", async () => {
  frameApis = {
    2: {
      generate: () => ({
        pageContent: "[ref_5] button \"Run\"",
        viewport: { width: 100, height: 100 },
        count: 2,
        url: "https://frame.test/",
      }),
    },
    0: {
      generate: () => ({
        pageContent: "[ref_1] button \"Main\"",
        viewport: { width: 800, height: 600 },
        count: 3,
        url: "https://example.test/",
      }),
    },
  }
  const result = await a11y.generateTreeFrames(6, { filter: "all" })
  assert.deepEqual(result.frames.map((frame) => frame.frameId), [0, 2])
  assert.equal(result.count, 5)
  assert.equal(result.frames[1].pageContent, "[f2_ref_5] button \"Run\"")
  assert.equal(
    result.combined,
    '[ref_1] button "Main"\n\n[frame 2: https://frame.test/]\n[f2_ref_5] button "Run"',
  )
  assert.deepEqual(executeCalls[0].target, { tabId: 6, allFrames: true })
  assert.deepEqual(executeCalls[0].args, ["generate", [{ filter: "all" }]])
})

test("allFrames injects and retries when a frame has no bridge", async () => {
  frameApis = {
    0: { generate: () => ({ pageContent: "main", viewport: { width: 1, height: 1 }, count: 1, url: "" }) },
    4: undefined,
  }
  afterInjectApis = {
    0: { generate: () => ({ pageContent: "main", viewport: { width: 1, height: 1 }, count: 1, url: "" }) },
    4: {
      generate: () => ({
        pageContent: "child",
        viewport: { width: 1, height: 1 },
        count: 1,
        url: "https://child.test/",
      }),
    },
  }
  const result = await a11y.generateTreeFrames(6, {})
  assert.equal(result.frames.length, 2)
  assert.equal(injectCalls.length, 1)
  assert.deepEqual(injectCalls[0].target, { tabId: 6, allFrames: true })
  assert.equal(injectCalls[0].files[0], "assets/content.js")
})

test("allFrames ignores injection failures and filters missing or undefined results", async () => {
  throwOnInject = true
  frameApis = {
    0: { generate: () => ({ pageContent: "main", viewport: { width: 1, height: 1 }, count: 1, url: "" }) },
    4: undefined,
  }
  const result = await a11y.generateTreeFrames(6, {})
  // Frame 4 had a missing bridge, injection failed, retry returns missing -> filtered.
  assert.equal(result.frames.length, 1)
  assert.equal(result.frames[0].frameId, 0)
  assert.equal(injectCalls.length, 1)
})

test("allFrames converts execution errors into prepare errors or tab errors", async () => {
  throwOnExecute = (options) => {
    if (options.target?.allFrames && !options.files) throw new Error("No frame with id 0")
  }
  await assert.rejects(
    () => a11y.generateTreeFrames(6, {}),
    /Could not prepare the page\./,
  )
  overrideTab = { id: 6, url: "chrome://newtab" }
  await assert.rejects(
    () => a11y.generateTreeFrames(6, {}),
    /The tab is at "chrome:\/\/newtab"\. Use the navigate tool/,
  )
})

test("findElementsFrames prefixes iframe refs and skips invalid results", async () => {
  const base = {
    role: "button",
    name: "Go",
    tag: "button",
    rect: { x: 0, y: 0, width: 1, height: 1 },
  }
  frameApis = {
    0: { find: () => [{ ...base, ref: "ref_1" }, { ...base, ref: "ref_2" }] },
    5: { find: () => [{ ...base, ref: "ref_3" }] },
    7: { find: () => "not-an-array" },
  }
  const elements = await a11y.findElementsFrames(3, "go", 10)
  assert.deepEqual(
    elements.map((element) => element.ref),
    ["ref_1", "ref_2", "f5_ref_3"],
  )
})

test("pageTextFrames merges main text with non-empty child frames", async () => {
  // Only iframe content: the first result becomes the main entry.
  frameApis = {
    2: {
      pageText: () => ({
        text: "child only",
        title: "Child",
        url: "https://child.test/",
        source: "body",
      }),
    },
  }
  const onlyChild = await a11y.pageTextFrames(4, 1000)
  assert.equal(onlyChild.text, "child only")
  assert.equal(onlyChild.title, "Child")

  frameApis = {
    0: {
      pageText: () => ({
        text: "main text",
        title: "Main",
        url: "https://example.test/",
        source: "main",
      }),
    },
    2: {
      pageText: () => ({
        text: "child text",
        title: "Child",
        url: "https://child.test/",
        source: "body",
      }),
    },
    3: {
      pageText: () => ({
        text: "   ",
        title: "Empty",
        url: "https://empty.test/",
        source: "body",
      }),
    },
  }
  const merged = await a11y.pageTextFrames(4, 1000)
  assert.equal(merged.text, "main text\n\n---\n\n[frame 2: https://child.test/]\nchild text")
  assert.equal(merged.title, "Main")

  frameApis = {}
  await assert.rejects(() => a11y.pageTextFrames(4, 1000), /The page has no readable text\./)
})

test("allFrames result without frameId defaults to frame 0", async () => {
  frameApis = {
    0: { find: () => [{ ref: "ref_1", role: "link", name: "A", tag: "a", rect: { x: 0, y: 0, width: 1, height: 1 } }] },
  }
  chrome.scripting.executeScript = async (options: any) => {
    executeCalls.push(options)
    ;(globalThis as any).window = { __piA11y: frameApis[0] }
    const result = options.func(...(options.args ?? []))
    return [{ result }]
  }
  const elements = await a11y.findElementsFrames(3, "a", 5)
  assert.equal(elements.length, 1)
  assert.equal(elements[0].ref, "ref_1")
})
