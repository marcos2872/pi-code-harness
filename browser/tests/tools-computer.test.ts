import test from "node:test"
import assert from "node:assert/strict"
import { createFakeChrome, makeCtx, makeCdp, makeTabs } from "./helpers-tools"
import { createBridge } from "./helpers-bridge"

const chrome = createFakeChrome()
;(globalThis as any).chrome = chrome
const bridge = createBridge(chrome)

const { computerTools } = await import("../src/background/tools/computer")

function setTab(id: number, overrides: Record<string, any> = {}) {
  chrome.__tabs.set(id, {
    id,
    title: "Example",
    url: "https://example.test/",
    status: "complete",
    windowId: 1,
    groupId: 0,
    active: true,
    ...overrides,
  })
}

function defaultApi(overrides: Record<string, (...args: any[]) => any> = {}) {
  const calls: any[] = []
  const api: Record<string, (...args: any[]) => any> = {
    resolve: (ref: string) => {
      calls.push(["resolve", ref])
      return {
        ref,
        role: "button",
        name: "Go",
        tag: "button",
        rect: { x: 10, y: 20, width: 100, height: 40 },
        x: 60,
        y: 40,
      }
    },
    clickRef: (ref: string) => {
      calls.push(["clickRef", ref])
      return { ok: true }
    },
    hoverRef: (ref: string) => {
      calls.push(["hoverRef", ref])
      return { ok: true }
    },
    scrollRef: (ref: string) => {
      calls.push(["scrollRef", ref])
      return { ok: true }
    },
    focusRef: (ref: string) => {
      calls.push(["focusRef", ref])
      return { ok: true }
    },
    ...overrides,
  }
  bridge.setMain(api)
  for (const frameId of [2, 3, 4]) bridge.setFrame(frameId, api)
  return calls
}

test.beforeEach(() => {
  bridge.reset()
  chrome.__tabs.clear()
  chrome.__tabGroups.clear()
  chrome.__updatedListeners.clear()
  setTab(1)
  chrome.tabs.get = async (id: number) => {
    const tab = chrome.__tabs.get(id)
    if (!tab) throw new Error(`No tab with id: ${id}.`)
    return { ...tab }
  }
  chrome.tabs.query = async (query: any = {}) =>
    [...chrome.__tabs.values()]
      .filter((tab) => (query.windowId === undefined ? true : tab.windowId === query.windowId))
      .map((tab) => ({ ...tab }))
  chrome.windows.getLastFocused = async () => ({ id: 1 })
})

test("computer requires an action and waits with clamped duration and abort", async () => {
  await assert.rejects(
    () => computerTools.computer({}, makeCtx().ctx),
    /Missing required parameter: action\./,
  )

  const aborted = new AbortController()
  aborted.abort()
  const first = makeCtx({ signal: aborted.signal })
  await assert.rejects(
    () => computerTools.computer({ action: "wait" }, first.ctx),
    /Execution interrupted by the user\./,
  )
  assert.equal(first.calls.indicator[0][1], "Waiting 1s")
  assert.equal(first.calls.hideIndicator.length, 1)

  const clamped = makeCtx({ signal: aborted.signal })
  await assert.rejects(
    () => computerTools.computer({ action: "wait", duration: 99 }, clamped.ctx),
    /Execution interrupted/,
  )
  assert.equal(clamped.calls.indicator[0][1], "Waiting 10s")

  const quick = makeCtx()
  const ok = await computerTools.computer({ action: "wait", duration: 0 }, quick.ctx)
  assert.equal(ok.content, "Waited 0.1s.")
  assert.equal(quick.calls.indicator[0][1], "Waiting 0.1s")

  const aborting = new AbortController()
  setTimeout(() => aborting.abort(), 5)
  const middle = makeCtx({ signal: aborting.signal })
  await assert.rejects(
    () => computerTools.computer({ action: "wait", duration: 0.1 }, middle.ctx),
    /Execution interrupted by the user\./,
  )
  assert.equal(middle.calls.hideIndicator.length, 1)
})

test("computer screenshot asks, hides the overlay and captures via CDP", async () => {
  let asked: any
  const denied = await computerTools.computer(
    { action: "screenshot" },
    makeCtx({
      ask: async (input: any) => {
        asked = input
        return false
      },
    }).ctx,
  )
  assert.match(denied.content, /Screenshot denied by the user\./)
  assert.equal(asked.title, "Take a screenshot")
  assert.equal(asked.detail, "Example")
  assert.equal(asked.url, "https://example.test/")

  const shots: any[] = []
  const cdp = makeCdp({
    screenshot: async (tabId: number, options: any) => {
      shots.push([tabId, options])
      return "PNGDATA"
    },
  })
  const { ctx, calls } = makeCtx({ cdp })
  const result = await computerTools.computer({ action: "screenshot" }, ctx)
  assert.equal(result.content, "Screenshot captured (Example).")
  assert.equal(result.images?.[0]?.mime, "image/png")
  assert.equal(result.images?.[0]?.data, "PNGDATA")
  assert.match(result.images?.[0]?.name ?? "", /^screenshot-\d+\.png$/)
  assert.deepEqual(shots, [[1, undefined]])
  assert.equal(calls.indicator[0][1], "Capturando screenshot")
  assert.ok(bridge.state.executeCalls.some((call) => typeof call.func === "function"))

  chrome.tabs.get = async () => {
    throw new Error("closed")
  }
  const fallbackTitle = await computerTools.computer({ action: "screenshot" }, makeCtx({ cdp }).ctx)
  assert.equal(fallbackTitle.content, "Screenshot captured (page).")
})

test("computer zoom asks, builds clips and clamps regions", async () => {
  const denied = await computerTools.computer(
    { action: "zoom" },
    makeCtx({ ask: async () => false }).ctx,
  )
  assert.match(denied.content, /Capture denied by the user\./)

  const shots: any[] = []
  const cdp = makeCdp({
    screenshot: async (_tabId: number, options: any) => {
      shots.push(options)
      return "IMG"
    },
  })
  const { ctx, calls } = makeCtx({ cdp })
  const result = await computerTools.computer({ action: "zoom", region: [100, 200, 300, 400] }, ctx)
  assert.equal(result.content, "Region captured.")
  assert.match(result.images?.[0]?.name ?? "", /^zoom-\d+\.png$/)
  assert.deepEqual(shots[0], { clip: { x: 100, y: 200, width: 200, height: 200, scale: 2 } })
  assert.equal(calls.indicator[0][1], "Capturing region")

  await computerTools.computer({ action: "zoom", region: [300, 400, 100, 200] }, makeCtx({ cdp }).ctx)
  assert.deepEqual(shots[1], { clip: { x: 100, y: 200, width: 200, height: 200, scale: 2 } })
  await computerTools.computer({ action: "zoom", region: [50, 60, 50, 60] }, makeCtx({ cdp }).ctx)
  assert.deepEqual(shots[2], { clip: { x: 50, y: 60, width: 1, height: 1, scale: 2 } })
  await computerTools.computer({ action: "zoom", region: "bad" }, makeCtx({ cdp }).ctx)
  assert.deepEqual(shots[3], {})
  await computerTools.computer({ action: "zoom", region: [1, 2, "x", 4] }, makeCtx({ cdp }).ctx)
  assert.deepEqual(shots[4], {})
})

test("computer click on iframe refs uses DOM events and reports adopted tabs", async () => {
  const apiCalls = defaultApi()
  const { ctx, calls } = makeCtx({ tabs: makeTabs({ groupOf: async () => null }) })
  const result = await computerTools.computer({ action: "click", ref: "f2_ref_1" }, ctx)
  assert.equal(result.content, "Clicked f2_ref_1 (iframe, via DOM events).")
  assert.deepEqual(apiCalls, [["clickRef", "ref_1"]])
  assert.equal(calls.indicator[0][1], "Clicking")
  assert.equal(calls.hideIndicator[0], 1)

  defaultApi({ clickRef: () => ({ ok: false, error: "iframe gone" }) })
  await assert.rejects(
    () => computerTools.computer({ action: "click", ref: "f2_ref_1" }, makeCtx().ctx),
    /iframe gone/,
  )
  defaultApi({ clickRef: () => ({ ok: false }) })
  await assert.rejects(
    () => computerTools.computer({ action: "click", ref: "f2_ref_1" }, makeCtx().ctx),
    /Failed to click the element\./,
  )
})

test("computer click adopts opener tabs and skips unrelated ones", async () => {
  defaultApi()
  setTab(1, { windowId: 1, opacity: 1 })
  setTab(2, { windowId: 1, groupId: 2, openerTabId: 1 })
  setTab(3, { windowId: 1, groupId: 1, openerTabId: 1 })
  setTab(4, { windowId: 1, groupId: 2, openerTabId: 99 })
  chrome.__tabs.set(5, { windowId: 1, groupId: 2, openerTabId: 1 } as any)
  const added: any[] = []
  const { ctx } = makeCtx({
    tabs: makeTabs({
      groupOf: async () => 1,
      addTab: async (sessionID: string, tabId: number) => {
        added.push([sessionID, tabId])
        return 1
      },
    }),
  })
  const result = await computerTools.computer({ action: "click", ref: "f2_ref_1" }, ctx)
  assert.deepEqual(added, [["session-1", 2]])
  assert.match(result.content, /Clicked f2_ref_1 \(iframe, via DOM events\)\./)
  assert.match(result.content, /new tab opened as Tab ID 2 and joined this session's group/)
})

test("computer click on coordinates dispatches mouse events with button and count", async () => {
  const mouse: any[] = []
  const { ctx, calls } = makeCtx({
    cdp: makeCdp({
      mouse: async (...args: any[]) => {
        mouse.push(args)
      },
    }),
    tabs: makeTabs({ groupOf: async () => null }),
  })
  const result = await computerTools.computer(
    { action: "click", coordinate: [100.4, 200.6], button: "right", click_count: 5 },
    ctx,
  )
  assert.equal(result.content, "Clicked (100, 201).")
  assert.equal(calls.indicator[0][1], "Clicking")
  assert.deepEqual(calls.cursor[0], [1, 100.4, 200.6, { click: true }])
  assert.equal(mouse.length, 7)
  assert.deepEqual(mouse[0], [1, "mouseMoved", 100.4, 200.6])
  assert.deepEqual(mouse[1], [1, "mousePressed", 100.4, 200.6, { button: "right", clickCount: 1 }])
  assert.deepEqual(mouse[6], [1, "mouseReleased", 100.4, 200.6, { button: "right", clickCount: 3 }])
  assert.equal(calls.hideIndicator.length, 1)

  const mouse2: any[] = []
  await computerTools.computer(
    { action: "click", coordinate: [10, 20], button: "middle", clickCount: 2 },
    makeCtx({
      cdp: makeCdp({ mouse: async (...args: any[]) => mouse2.push(args) }),
      tabs: makeTabs({ groupOf: async () => null }),
    }).ctx,
  )
  assert.equal(mouse2[1][4].button, "middle")
  assert.equal(mouse2.length, 5)
  // button default and click count minimum.
  const mouse3: any[] = []
  await computerTools.computer(
    { action: "click", coordinate: [10, 20], button: "other", click_count: 0 },
    makeCtx({
      cdp: makeCdp({ mouse: async (...args: any[]) => mouse3.push(args) }),
      tabs: makeTabs({ groupOf: async () => null }),
    }).ctx,
  )
  assert.equal(mouse3[1][4].button, "left")
  assert.equal(mouse3.length, 3)
})

test("computer click validates points and handles stale refs", async () => {
  defaultApi()
  await assert.rejects(
    () => computerTools.computer({ action: "click" }, makeCtx().ctx),
    /Provide `ref` or `coordinate`\./,
  )
  await assert.rejects(
    () => computerTools.computer({ action: "click", coordinate: [Number.NaN, 1] }, makeCtx().ctx),
    /Invalid coordinate\./,
  )
  defaultApi({ resolve: () => null })
  await assert.rejects(
    () => computerTools.computer({ action: "click", ref: "ref_1" }, makeCtx().ctx),
    /Ref ref_1 is stale, hidden, or not found\. Call read_page again\./,
  )
})

test("computer click handles CDP failures with and without a fallback ref", async () => {
  defaultApi()
  const mouseFail = async () => {
    throw new Error("DevTools open")
  }
  // Coordinate click: rethrows and hides the indicator.
  const noRef = makeCtx({ cdp: makeCdp({ mouse: mouseFail }) })
  await assert.rejects(
    () => computerTools.computer({ action: "click", coordinate: [1, 2] }, noRef.ctx),
    /DevTools open/,
  )
  assert.equal(noRef.calls.hideIndicator.length, 1)

  // Main-frame ref: falls back to DOM clickRef.
  const fallbackCalls = defaultApi()
  const result = await computerTools.computer(
    { action: "click", ref: "ref_1" },
    makeCtx({ cdp: makeCdp({ mouse: mouseFail }), tabs: makeTabs({ groupOf: async () => null }) }).ctx,
  )
  assert.match(result.content, /Clicked \(60, 40\)\./)
  assert.ok(fallbackCalls.some((entry) => entry[0] === "resolve"))
  assert.ok(fallbackCalls.some((entry) => entry[0] === "clickRef"))

  defaultApi({ clickRef: () => ({ ok: false, error: "fallback failed" }) })
  const failing = makeCtx({ cdp: makeCdp({ mouse: mouseFail }) })
  await assert.rejects(
    () => computerTools.computer({ action: "click", ref: "ref_1" }, failing.ctx),
    /fallback failed/,
  )
  assert.equal(failing.calls.hideIndicator.length, 1)

  defaultApi({ clickRef: () => ({ ok: false }) })
  await assert.rejects(
    () =>
      computerTools.computer(
        { action: "click", ref: "ref_1" },
        makeCtx({ cdp: makeCdp({ mouse: mouseFail }) }).ctx,
      ),
    /Failed to click \(DevTools open\?\)\./,
  )
})

test("computer click waits for a loading tab before adopting openers", async () => {
  defaultApi()
  let gets = 0
  chrome.tabs.get = async (id: number) => {
    gets += 1
    const base = { id, title: "Loading", url: "https://loading.test/", windowId: 1, groupId: 0 }
    return gets <= 2 ? { ...base, status: "loading" } : { ...base, status: "complete" }
  }
  const { ctx } = makeCtx({ tabs: makeTabs({ groupOf: async () => null }) })
  const result = await computerTools.computer({ action: "click", coordinate: [5, 6] }, ctx)
  assert.equal(result.content, "Clicked (5, 6).")
  assert.ok(gets >= 3)
})

test("computer hover handles iframe refs, coordinates and CDP fallbacks", async () => {
  const apiCalls = defaultApi()
  let asked: any
  const iframe = await computerTools.computer(
    { action: "hover", ref: "f3_ref_2" },
    makeCtx({
      ask: async (input: any) => {
        asked = input
        return true
      },
    }).ctx,
  )
  assert.equal(iframe.content, "Hovered at f3_ref_2 (iframe, via DOM events).")
  assert.deepEqual(apiCalls, [["hoverRef", "ref_2"]])
  assert.equal(asked.title, "Move the mouse")
  assert.equal(asked.detail, "Element f3_ref_2")

  defaultApi({ hoverRef: () => ({ ok: false, error: "gone" }) })
  await assert.rejects(
    () => computerTools.computer({ action: "hover", ref: "f3_ref_2" }, makeCtx().ctx),
    /gone/,
  )
  defaultApi({ hoverRef: () => ({ ok: false }) })
  await assert.rejects(
    () => computerTools.computer({ action: "hover", ref: "f3_ref_2" }, makeCtx().ctx),
    /Falha no hover\./,
  )

  const mouse: any[] = []
  const { ctx, calls } = makeCtx({
    cdp: makeCdp({ mouse: async (...args: any[]) => mouse.push(args) }),
  })
  const main = await computerTools.computer({ action: "hover", ref: "ref_1" }, ctx)
  assert.equal(main.content, "Hovered at (60, 40).")
  assert.deepEqual(mouse[0], [1, "mouseMoved", 60, 40])
  assert.deepEqual(calls.cursor[0], [1, 60, 40, undefined])

  const coord = await computerTools.computer(
    { action: "hover", coordinate: [7.2, 8.8] },
    makeCtx().ctx,
  )
  assert.equal(coord.content, "Hovered at (7, 9).")

  await assert.rejects(
    () => computerTools.computer({ action: "hover" }, makeCtx().ctx),
    /Provide `ref` or `coordinate`\./,
  )
})

test("computer hover falls back to DOM events when CDP fails", async () => {
  defaultApi()
  const mouseFail = async () => {
    throw new Error("DevTools open")
  }
  await assert.rejects(
    () =>
      computerTools.computer(
        { action: "hover", coordinate: [1, 2] },
        makeCtx({ cdp: makeCdp({ mouse: mouseFail }) }).ctx,
      ),
    /DevTools open/,
  )

  const fallbackCalls = defaultApi()
  const result = await computerTools.computer(
    { action: "hover", ref: "ref_1" },
    makeCtx({ cdp: makeCdp({ mouse: mouseFail }) }).ctx,
  )
  assert.equal(result.content, "Hovered at (60, 40).")
  assert.ok(fallbackCalls.some((entry) => entry[0] === "hoverRef"))

  defaultApi({ hoverRef: () => ({ ok: false, error: "hover failed" }) })
  await assert.rejects(
    () =>
      computerTools.computer(
        { action: "hover", ref: "ref_1" },
        makeCtx({ cdp: makeCdp({ mouse: mouseFail }) }).ctx,
      ),
    /hover failed/,
  )
  defaultApi({ hoverRef: () => ({ ok: false }) })
  await assert.rejects(
    () =>
      computerTools.computer(
        { action: "hover", ref: "ref_1" },
        makeCtx({ cdp: makeCdp({ mouse: mouseFail }) }).ctx,
      ),
    /Falha no hover \(DevTools aberto\?\)\./,
  )
})

test("computer type focuses refs, types text and submits with Enter", async () => {
  await assert.rejects(
    () => computerTools.computer({ action: "type" }, makeCtx().ctx),
    /Informe `text`\./,
  )
  await assert.rejects(
    () => computerTools.computer({ action: "type", text: "" }, makeCtx().ctx),
    /Informe `text`\./,
  )

  const typed: any[] = []
  const keys: any[] = []
  const apiCalls = defaultApi()
  const { ctx, calls } = makeCtx({
    cdp: makeCdp({
      text: async (...args: any[]) => typed.push(args),
      key: async (...args: any[]) => keys.push(args),
    }),
    tabs: makeTabs({ groupOf: async () => null }),
  })
  const result = await computerTools.computer(
    { action: "type", text: "hello", ref: "ref_3", submit: true },
    ctx,
  )
  assert.equal(result.content, "Typed 5 character(s) and pressed Enter.")
  assert.deepEqual(typed, [[1, "hello"]])
  assert.deepEqual(apiCalls, [["focusRef", "ref_3"]])
  assert.deepEqual(keys[0], [
    1,
    "keyDown",
    "Enter",
    { code: "Enter", windowsVirtualKeyCode: 13 },
  ])
  assert.deepEqual(keys[1], [
    1,
    "keyUp",
    "Enter",
    { code: "Enter", windowsVirtualKeyCode: 13 },
  ])
  assert.equal(calls.indicator[0][1], "Digitando")
  assert.equal(calls.hideIndicator.length, 1)

  const withoutRef = await computerTools.computer(
    { action: "type", text: "hi" },
    makeCtx({ cdp: makeCdp({ text: async () => {} }), tabs: makeTabs({ groupOf: async () => null }) }).ctx,
  )
  assert.equal(withoutRef.content, "Typed 2 character(s).")
})

test("computer type reports focus failures and hides indicator on error", async () => {
  defaultApi({ focusRef: () => ({ ok: false, error: "no focus" }) })
  await assert.rejects(
    () => computerTools.computer({ action: "type", text: "x", ref: "ref_1" }, makeCtx().ctx),
    /no focus/,
  )
  defaultApi({ focusRef: () => ({ ok: false }) })
  await assert.rejects(
    () => computerTools.computer({ action: "type", text: "x", ref: "ref_1" }, makeCtx().ctx),
    /Failed to focus the field\./,
  )

  const failing = makeCtx({
    cdp: makeCdp({
      text: async () => {
        throw new Error("typing failed")
      },
    }),
  })
  await assert.rejects(
    () => computerTools.computer({ action: "type", text: "x" }, failing.ctx),
    /typing failed/,
  )
  assert.equal(failing.calls.hideIndicator.length, 1)
})

test("computer key validates keys and maps named, symbol and function keys", async () => {
  await assert.rejects(
    () => computerTools.computer({ action: "key" }, makeCtx().ctx),
    /Missing required parameter: keys\./,
  )

  const aborted = new AbortController()
  aborted.abort()
  const cases: Array<[string, any]> = [
    ["a", { key: "a", code: "KeyA", vk: 65, modifiers: 0, text: "a" }],
    ["Shift+a", { key: "A", code: "KeyA", vk: 65, modifiers: 8, text: "A" }],
    ["Ctrl+c", { key: "c", code: "KeyC", vk: 67, modifiers: 2, text: undefined }],
    ["!", { key: "!", code: "Digit1", vk: 49, modifiers: 8, text: "!" }],
    ["Enter", { key: "Enter", code: "Enter", vk: 13, modifiers: 0, text: undefined }],
    ["Space", { key: " ", code: "Space", vk: 32, modifiers: 0, text: undefined }],
    ["F12", { key: "F12", code: "F12", vk: 123, modifiers: 0, text: undefined }],
    ["F5", { key: "F5", code: "F5", vk: 116, modifiers: 0, text: undefined }],
    ["Hyper", { key: "Hyper", code: "", vk: undefined, modifiers: 0, text: undefined }],
    ["€", { key: "€", code: "", vk: undefined, modifiers: 0, text: "€" }],
    ["+", { key: "+", code: "Equal", vk: 187, modifiers: 8, text: "+" }],
    ["Shift+", { key: "+", code: "Equal", vk: 187, modifiers: 8, text: "+" }],
    ["Ctrl++", { key: "+", code: "Equal", vk: 187, modifiers: 10, text: undefined }],
    ["Shift", { key: "Shift", code: "", vk: undefined, modifiers: 8, text: undefined }],
  ]
  for (const [raw, expected] of cases) {
    const keys: any[] = []
    const { ctx } = makeCtx({
      signal: aborted.signal,
      cdp: makeCdp({ key: async (...args: any[]) => keys.push(args) }),
    })
    await assert.rejects(
      () => computerTools.computer({ action: "key", keys: raw }, ctx),
      /Execution interrupted by the user\./,
    )
    assert.equal(keys.length, 2, `two key calls for ${raw}`)
    assert.deepEqual(
      keys[0],
      [
        1,
        "keyDown",
        expected.key,
        {
          code: expected.code,
          windowsVirtualKeyCode: expected.vk,
          modifiers: expected.modifiers,
          text: expected.text,
        },
      ],
      `keyDown for ${raw}`,
    )
    assert.equal(keys[1][1], "keyUp")
    assert.equal(keys[1][3].text, undefined)
  }

  // Shift+digit is rejected.
  await assert.rejects(
    () => computerTools.computer({ action: "key", keys: "Shift+5" }, makeCtx().ctx),
    /Cannot infer the shifted character for 5/,
  )

  // Successful key press returns the content and adopts openers.
  const keys: any[] = []
  const result = await computerTools.computer(
    { action: "key", keys: "del" },
    makeCtx({
      cdp: makeCdp({ key: async (...args: any[]) => keys.push(args) }),
      tabs: makeTabs({ groupOf: async () => null }),
    }).ctx,
  )
  assert.equal(result.content, "Pressed key del.")
  assert.equal(keys[0][2], "Delete")
})

test("computer key ask details include keys and coordinates", async () => {
  const aborted = new AbortController()
  aborted.abort()
  let asked: any
  await assert.rejects(
    () =>
      computerTools.computer(
        { action: "key", keys: "Escape" },
        makeCtx({
          signal: aborted.signal,
          ask: async (input: any) => {
            asked = input
            return true
          },
        }).ctx,
      ),
    /Execution interrupted/,
  )
  assert.equal(asked.title, "Press a key")
  assert.equal(asked.detail, "Escape")

  let askedCoord: any
  await assert.rejects(
    () =>
      computerTools.computer(
        { action: "key", keys: "a", coordinate: [12.4, 7.8] },
        makeCtx({
          signal: aborted.signal,
          ask: async (input: any) => {
            askedCoord = input
            return true
          },
        }).ctx,
      ),
    /Execution interrupted/,
  )
  // Coordinate takes precedence over keys in actionDetail.
  assert.equal(askedCoord.detail, "Coordinate 12.4, 7.8")
})

test("computer click asks with coordinate detail and honors denial", async () => {
  const denied = await computerTools.computer(
    { action: "click", coordinate: [3, 4] },
    makeCtx({ ask: async () => false }).ctx,
  )
  assert.equal(denied.content, "Action denied by the user.")

  const mouse = async () => {}
  const asked2: any[] = []
  await computerTools.computer(
    { action: "click", coordinate: [12.4, 7.8] },
    makeCtx({
      ask: async (input: any) => {
        asked2.push(input)
        return true
      },
      cdp: makeCdp({ mouse }),
      tabs: makeTabs({ groupOf: async () => null }),
    }).ctx,
  )
  assert.equal(asked2[0].title, "Click on the page")
  assert.equal(asked2[0].detail, "Coordinate 12.4, 7.8")
})

test("computer unknown action asks then throws", async () => {
  let asked: any
  await assert.rejects(
    () =>
      computerTools.computer(
        { action: "wat", text: "x".repeat(2500) },
        makeCtx({
          ask: async (input: any) => {
            asked = input
            return true
          },
        }).ctx,
      ),
    /Unknown action: wat/,
  )
  assert.equal(asked.title, "Action: wat")
  assert.equal(asked.text.length, 2000)
  assert.equal(asked.detail, undefined)
})

test("computer scroll handles directions, clamping, iframe refs and center fallback", async () => {
  await assert.rejects(
    () => computerTools.computer({ action: "scroll", scroll_direction: "sideways" }, makeCtx().ctx),
    /Invalid scroll direction: sideways\. Use up, down, left or right\./,
  )

  defaultApi({ scrollRef: () => ({ ok: true }) })
  const iframe = await computerTools.computer(
    { action: "scroll", ref: "f4_ref_1" },
    makeCtx().ctx,
  )
  assert.equal(iframe.content, "Scrolled to f4_ref_1 (iframe).")
  defaultApi({ scrollRef: () => ({ ok: false, error: "no scroll" }) })
  await assert.rejects(
    () => computerTools.computer({ action: "scroll", ref: "f4_ref_1" }, makeCtx().ctx),
    /no scroll/,
  )
  defaultApi({ scrollRef: () => ({ ok: false }) })
  await assert.rejects(
    () => computerTools.computer({ action: "scroll", ref: "f4_ref_1" }, makeCtx().ctx),
    /Failed to scroll to the element\./,
  )

  const wheels: any[] = []
  const { ctx, calls } = makeCtx({
    cdp: makeCdp({ wheel: async (...args: any[]) => wheels.push(args) }),
    tabs: makeTabs({ groupOf: async () => null }),
  })
  const down = await computerTools.computer(
    { action: "scroll", coordinate: [100, 200], scroll_direction: "down", scroll_amount: 0 },
    ctx,
  )
  assert.equal(down.content, "Scrolled down by 50px.")
  assert.deepEqual(wheels[0], [1, 100, 200, 0, 50])
  assert.deepEqual(calls.cursor[0], [1, 100, 200, undefined])
  assert.equal(calls.indicator[0][1], "Rolando")
  assert.equal(calls.hideIndicator.length, 1)

  const centerWheels: any[] = []
  const centered = await computerTools.computer(
    { action: "scroll", scroll_direction: "up", scroll_amount: 99_999 },
    makeCtx({
      cdp: makeCdp({ wheel: async (...args: any[]) => centerWheels.push(args) }),
      tabs: makeTabs({ groupOf: async () => null }),
    }).ctx,
  )
  assert.equal(centered.content, "Scrolled up by 5000px.")
  assert.deepEqual(centerWheels[0], [1, 500, 400, 0, -5000])

  const aborted = new AbortController()
  aborted.abort()
  for (const [direction, expectedX, expectedY] of [
    ["up", 0, -50],
    ["left", -50, 0],
    ["right", 50, 0],
  ] as const) {
    const callsDir: any[] = []
    const { ctx: dirCtx } = makeCtx({
      signal: aborted.signal,
      cdp: makeCdp({ wheel: async (...args: any[]) => callsDir.push(args) }),
      tabs: makeTabs({ groupOf: async () => null }),
    })
    await assert.rejects(
      () =>
        computerTools.computer(
          {
            action: "scroll",
            scroll_direction: direction,
            scroll_amount: 0,
            ref: "ref_1",
          },
          dirCtx,
        ),
      /Execution interrupted/,
    )
    assert.deepEqual(callsDir[0], [1, 60, 40, expectedX, expectedY])
  }
  // Defaults: direction down and amount 600, using the resolved ref point.
  const defaults: any[] = []
  await computerTools.computer(
    { action: "scroll", ref: "ref_1" },
    makeCtx({
      cdp: makeCdp({ wheel: async (...args: any[]) => defaults.push(args) }),
      tabs: makeTabs({ groupOf: async () => null }),
    }).ctx,
  )
  assert.deepEqual(defaults[0], [1, 60, 40, 0, 600])
})

test("computer scroll center falls back to a default point when scripting returns nothing", async () => {
  chrome.scripting.executeScript = async () => []
  const wheels: any[] = []
  const { ctx, calls } = makeCtx({
    cdp: makeCdp({ wheel: async (...args: any[]) => wheels.push(args) }),
    tabs: makeTabs({ groupOf: async () => null }),
  })
  const result = await computerTools.computer({ action: "scroll" }, ctx)
  assert.equal(result.content, "Scrolled down by 600px.")
  assert.deepEqual(calls.cursor[0], [1, 400, 300, undefined])
  assert.deepEqual(wheels[0], [1, 400, 300, 0, 600])
})

test("computer click center fallback is not used because clicks require a point", async () => {
  await assert.rejects(
    () => computerTools.computer({ action: "click" }, makeCtx().ctx),
    /Provide `ref` or `coordinate`\./,
  )
})

test("javascript_tool asks, evaluates and renders all result types", async () => {
  await assert.rejects(
    () => computerTools.javascript_tool({}, makeCtx().ctx),
    /Missing required parameter: text\./,
  )
  let asked: any
  const denied = await computerTools.javascript_tool(
    { text: "1+1" },
    makeCtx({
      ask: async (input: any) => {
        asked = input
        return false
      },
    }).ctx,
  )
  assert.match(denied.content, /Execution denied by the user\./)
  assert.equal(asked.title, "Run JavaScript on the page")
  assert.equal(asked.detail, "Example")
  assert.equal(asked.url, "https://example.test/")
  assert.equal(asked.text, "1+1")

  const calls: any[] = []
  const evaluate = (response: any) => async (...args: any[]) => {
    calls.push(args)
    return response
  }
  const run = async (response: any, code = "code") => {
    const { ctx, calls: lifecycle } = makeCtx({
      cdp: makeCdp({ evaluate: evaluate(response) }),
    })
    const result = await computerTools.javascript_tool({ text: code }, ctx)
    assert.equal(lifecycle.indicator[0][1], "Running JavaScript")
    return result
  }
  assert.equal((await run({ value: undefined })).content, "undefined")
  assert.equal((await run({ value: "hello" })).content, "hello")
  assert.equal((await run({ value: { a: 1 } })).content, JSON.stringify({ a: 1 }, null, 2))
  assert.equal((await run({ value: Symbol("s") })).content, "Symbol(s)")
  assert.deepEqual(calls.at(-1), [
    1,
    "code",
    { awaitPromise: true, timeoutMs: 10_000 },
  ])
  const exception = await run({ exception: "boom" })
  assert.equal(exception.content, "Execution error: boom")
  const longException = await run({ exception: "e".repeat(6000) })
  assert.match(longException.content, /output truncated at 5000 characters/)
  const longValue = await run({ value: "v".repeat(60_000) })
  assert.match(longValue.content, /output truncated at 50000 characters/)
  const objectResult = await run({ value: { a: 1 } })
  assert.equal(objectResult.metadata?.tabId, 1)

  // Long code is sliced to 2000 chars in the permission prompt; tab lookup failure tolerated.
  chrome.tabs.get = async () => {
    throw new Error("closed")
  }
  let askedLong: any
  await computerTools.javascript_tool(
    { text: "x".repeat(2500) },
    makeCtx({
      ask: async (input: any) => {
        askedLong = input
        return true
      },
      cdp: makeCdp({ evaluate: async () => ({ value: 1 }) }),
    }).ctx,
  )
  assert.equal(askedLong.text.length, 2000)
  assert.equal(askedLong.detail, undefined)
})

test("read_console_messages filters, formats, limits and clears", async () => {
  const runtimeCalls: number[] = []
  const cleared: number[] = []
  const entries = [
    { type: "log", text: "hello world", timestamp: 1 },
    {
      type: "error",
      text: "BOOM failed",
      timestamp: 2,
      url: "https://a.test/app.js",
      lineNumber: 12,
    },
    {
      type: "exception",
      text: "Uncaught",
      timestamp: 3,
      url: "https://a.test/x.js",
    },
    { type: "warning", text: "careful", timestamp: 4 },
  ]
  const cdp = makeCdp({
    enableRuntime: async (tabId: number) => runtimeCalls.push(tabId),
    consoleMessages: () => entries,
    clearConsole: (tabId: number) => cleared.push(tabId),
  })

  const none = await computerTools.read_console_messages(
    {},
    makeCtx({ cdp: makeCdp({ enableRuntime: async () => {}, consoleMessages: () => [] }) }).ctx,
  )
  assert.match(none.content, /No console messages found\./)

  const result = await computerTools.read_console_messages({}, makeCtx({ cdp }).ctx)
  assert.deepEqual(runtimeCalls, [1])
  assert.match(result.content, /Found 4 message\(s\):/)
  assert.match(result.content, /\[1\] \[LOG\]\nhello world/)
  assert.match(result.content, /\[2\] \[ERROR\] \(https:\/\/a\.test\/app\.js:12\)\nBOOM failed/)
  assert.match(result.content, /\[3\] \[EXCEPTION\]\nUncaught/)
  assert.match(result.content, /\[4\] \[WARNING\]/)

  const onlyErrors = await computerTools.read_console_messages(
    { onlyErrors: true },
    makeCtx({ cdp }).ctx,
  )
  assert.match(onlyErrors.content, /Found 2 message\(s\):/)
  assert.doesNotMatch(onlyErrors.content, /hello world/)
  const alias = await computerTools.read_console_messages(
    { only_errors: true, pattern: "boom" },
    makeCtx({ cdp }).ctx,
  )
  assert.match(alias.content, /Found 1 message\(s\):/)
  assert.match(alias.content, /BOOM failed/)

  const limited = await computerTools.read_console_messages(
    { limit: 1, clear: true },
    makeCtx({ cdp }).ctx,
  )
  assert.match(limited.content, /Found 4 message\(s\) \(showing 1\):/)
  assert.match(limited.content, /careful/)
  assert.deepEqual(cleared, [1])
  const clamped = await computerTools.read_console_messages(
    { limit: -3 },
    makeCtx({ cdp }).ctx,
  )
  assert.match(clamped.content, /showing 1/)
  assert.match(clamped.content, /careful/)
})

test("read_network_requests filters, formats, limits and clears", async () => {
  const networkCalls: number[] = []
  const cleared: number[] = []
  const entries = [
    {
      requestId: "1",
      url: "https://api.test/users",
      method: "GET",
      status: 200,
      domain: "api.test",
      timestamp: 1,
      requestHeaders: {
        authorization: "Bearer token",
        "content-type": "application/json",
        "x-other": "hidden",
        "x-custom": "yes",
      },
      responseHeaders: {
        location: "/next",
        "retry-after": "5",
        "set-cookie": "secret=1",
        "x-extra": "ok",
      },
    },
    {
      requestId: "2",
      url: "https://cdn.test/script.js",
      method: "POST",
      failed: "net::ERR_FAILED",
      domain: "cdn.test",
      timestamp: 2,
    },
    {
      requestId: "3",
      url: "https://slow.test/",
      method: "GET",
      domain: "slow.test",
      timestamp: 3,
    },
  ]
  const cdp = makeCdp({
    enableNetwork: async (tabId: number) => networkCalls.push(tabId),
    networkRequests: () => entries,
    clearNetwork: (tabId: number) => cleared.push(tabId),
  })

  const none = await computerTools.read_network_requests(
    {},
    makeCtx({ cdp: makeCdp({ enableNetwork: async () => {}, networkRequests: () => [] }) }).ctx,
  )
  assert.match(none.content, /No requests found\./)

  const result = await computerTools.read_network_requests({}, makeCtx({ cdp }).ctx)
  assert.deepEqual(networkCalls, [1])
  assert.match(result.content, /Found 3 request\(s\):/)
  assert.match(
    result.content,
    /1\. url: https:\/\/api\.test\/users\n   method: GET\n   statusCode: 200/,
  )
  assert.match(result.content, /statusCode: failed \(net::ERR_FAILED\)/)
  assert.match(result.content, /statusCode: pending/)
  assert.doesNotMatch(result.content, /authorization/)

  const verbose = await computerTools.read_network_requests(
    { verbose: true },
    makeCtx({ cdp }).ctx,
  )
  assert.match(verbose.content, /req\.authorization: Bearer token/)
  assert.match(verbose.content, /req\.content-type: application\/json/)
  assert.match(verbose.content, /res\.location: \/next/)
  assert.match(verbose.content, /res\.retry-after: 5/)
  assert.doesNotMatch(verbose.content, /x-other/)
  assert.doesNotMatch(verbose.content, /set-cookie/)

  const extras = await computerTools.read_network_requests(
    { includeHeaders: ["X-Custom", "x-extra", 7] },
    makeCtx({ cdp }).ctx,
  )
  assert.match(extras.content, /req\.x-custom: yes/)
  assert.match(extras.content, /res\.x-extra: ok/)
  assert.match(extras.content, /req\.authorization: Bearer token/)

  const filtered = await computerTools.read_network_requests(
    { urlPattern: "API", limit: 1, clear: true },
    makeCtx({ cdp }).ctx,
  )
  assert.match(filtered.content, /Found 1 request\(s\):/)
  assert.match(filtered.content, /api\.test\/users/)
  assert.deepEqual(cleared, [1])

  const alias = await computerTools.read_network_requests(
    { url_pattern: "slow", limit: 999 },
    makeCtx({ cdp }).ctx,
  )
  assert.match(alias.content, /Found 1 request\(s\):/)
  assert.match(alias.content, /slow\.test/)
  const limited = await computerTools.read_network_requests(
    { limit: 1 },
    makeCtx({ cdp }).ctx,
  )
  assert.match(limited.content, /Found 3 request\(s\) \(showing 1\):/)
})
