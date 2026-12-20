import test from "node:test"
import assert from "node:assert/strict"
import { createFakeChrome, makeCtx, makeTabs, makeCdp } from "./helpers-tools"

const chrome = createFakeChrome()
;(globalThis as any).chrome = chrome

const { tabsTools, tabContext, withIndicator } = await import("../src/background/tools/tabs")

test.beforeEach(() => {
  chrome.__tabs.clear()
  chrome.__tabGroups.clear()
  chrome.__updatedListeners.clear()
  chrome.tabs.get = async (id: number) => {
    const tab = chrome.__tabs.get(id)
    if (!tab) throw new Error(`No tab with id: ${id}.`)
    return { ...tab }
  }
  chrome.windows.update = async (_id: number, props: any) => ({ ...props })
})

test("tabContext includes the group when valid and omits it otherwise", async () => {
  const valid = await tabContext(
    makeCtx({
      tabs: makeTabs({
        snapshot: async () => ({
          groupId: 5,
          mainTabId: 2,
          tabs: [
            { id: 2, title: "Two", url: "https://two.test/", active: true },
            { id: 3, title: "Three", url: "https://three.test/", active: false },
          ],
        }),
      }),
    }).ctx,
    2,
  )
  const parsed = JSON.parse(valid)
  assert.deepEqual(parsed, {
    currentTabId: 2,
    tabGroupId: 5,
    availableTabs: [
      { tabId: 2, title: "Two", url: "https://two.test/" },
      { tabId: 3, title: "Three", url: "https://three.test/" },
    ],
    tabCount: 2,
  })

  const noGroup = await tabContext(
    makeCtx({ tabs: makeTabs({ snapshot: async () => ({ groupId: null, mainTabId: 1, tabs: [] }) }) }).ctx,
    1,
  )
  assert.equal("tabGroupId" in JSON.parse(noGroup), false)
  const nanGroup = await tabContext(
    makeCtx({ tabs: makeTabs({ snapshot: async () => ({ groupId: Number.NaN, mainTabId: 1, tabs: [] }) }) }).ctx,
    1,
  )
  assert.equal("tabGroupId" in JSON.parse(nanGroup), false)
})

test("withIndicator always hides the indicator", async () => {
  const { ctx, calls } = makeCtx()
  const value = await withIndicator(ctx, 9, "Working", async () => 42)
  assert.equal(value, 42)
  assert.deepEqual(calls.indicator[0], [9, "Working", true])
  assert.deepEqual(calls.hideIndicator, [9])
  await assert.rejects(
    () =>
      withIndicator(ctx, 9, "Failing", async () => {
        throw new Error("nope")
      }),
    /nope/,
  )
  assert.equal(calls.hideIndicator.length, 2)
})

test("tabs_context selects the main/active tab and reports tab list", async () => {
  const tabs = [
    { id: 1, title: "One", url: "https://one.test/", active: true },
    { id: 2, title: "Two", url: "https://two.test/", active: false },
  ]
  const { ctx } = makeCtx({
    tabs: makeTabs({
      snapshot: async () => ({ groupId: 1, mainTabId: 2, tabs }),
    }),
  })
  const result = JSON.parse((await tabsTools.tabs_context({}, ctx)).content)
  assert.equal(result.currentTabId, 2)
  assert.equal(result.tabGroupId, 1)
  assert.equal(result.tabCount, 2)

  const fallbackActive = JSON.parse(
    (
      await tabsTools.tabs_context(
        {},
        makeCtx({
          tabs: makeTabs({
            snapshot: async () => ({ groupId: 1, mainTabId: 99, tabs }),
          }),
        }).ctx,
      )
    ).content,
  )
  assert.equal(fallbackActive.currentTabId, 1)

  const noActive = JSON.parse(
    (
      await tabsTools.tabs_context(
        {},
        makeCtx({
          tabs: makeTabs({
            snapshot: async () => ({
              groupId: 1,
              mainTabId: null,
              tabs: [
                { id: 4, title: "Four", url: "https://four.test/", active: false },
                { id: 5, title: "Five", url: "https://five.test/", active: false },
              ],
            }),
          }),
        }).ctx,
      )
    ).content,
  )
  assert.equal(noActive.currentTabId, 4)

  const empty = JSON.parse(
    (
      await tabsTools.tabs_context(
        {},
        makeCtx({
          tabs: makeTabs({ snapshot: async () => ({ groupId: null, mainTabId: null, tabs: [] }) }),
        }).ctx,
      )
    ).content,
  )
  assert.equal(empty.currentTabId, undefined)
  assert.equal(empty.tabCount, 0)
})

test("tabs_context creates a tab when empty only if requested", async () => {
  let calls = 0
  let ensured = 0
  const snapshot = async () => {
    calls += 1
    if (calls === 1) return { groupId: null, mainTabId: null, tabs: [] }
    return {
      groupId: 2,
      mainTabId: 8,
      tabs: [{ id: 8, title: "Eight", url: "https://eight.test/", active: false }],
    }
  }
  const { ctx } = makeCtx({
    tabs: makeTabs({
      snapshot,
      ensure: async () => {
        ensured += 1
        return { sessionID: "session-1", groupId: 2, mainTabId: 8 }
      },
    }),
  })
  const result = JSON.parse((await tabsTools.tabs_context({ createIfEmpty: true }, ctx)).content)
  assert.equal(ensured, 1)
  assert.equal(result.currentTabId, 8)
  assert.equal(result.tabGroupId, 2)

  calls = 0
  ensured = 0
  const alias = JSON.parse(
    (
      await tabsTools.tabs_context(
        { create_if_empty: true },
        makeCtx({
          tabs: makeTabs({
            snapshot,
            ensure: async () => {
              ensured += 1
              return { sessionID: "session-1", groupId: 2, mainTabId: 8 }
            },
          }),
        }).ctx,
      )
    ).content,
  )
  assert.equal(ensured, 1)
  assert.equal(alias.currentTabId, 8)

  calls = 0
  ensured = 0
  await tabsTools.tabs_context({}, ctx)
  assert.equal(ensured, 0)
})

test("tabs_create defaults to about:blank, activates only when asked and runs prepareCapture", async () => {
  const createCalls: any[] = []
  const cdpCalls: string[] = []
  const { ctx, calls } = makeCtx({
    cdp: makeCdp({
      clearCapture: (id: number) => cdpCalls.push(`clear:${id}`),
      enableRuntime: async (id: number) => {
        cdpCalls.push(`runtime:${id}`)
      },
      enableNetwork: async (id: number) => {
        cdpCalls.push(`network:${id}`)
      },
      enablePage: async (id: number) => {
        cdpCalls.push(`page:${id}`)
      },
    }),
    tabs: makeTabs({
      createTab: async (
        _sessionID: string,
        url: string,
        active: boolean,
        options: { beforeNavigate?: (tabId: number) => Promise<void> },
      ) => {
        createCalls.push({ url, active })
        await options?.beforeNavigate?.(22)
        return 22
      },
    }),
  })
  chrome.tabs.get = async () => ({ id: 22, active: false })

  const result = await tabsTools.tabs_create({}, ctx)
  assert.deepEqual(createCalls[0], { url: "about:blank", active: false })
  assert.ok(cdpCalls.includes("clear:22"))
  assert.ok(cdpCalls.includes("runtime:22"))
  assert.ok(cdpCalls.includes("network:22"))
  assert.ok(cdpCalls.includes("page:22"))
  assert.equal(cdpCalls.filter((entry) => entry === "clear:22").length, 2)
  assert.match(result.content, /Tab created\. Tab ID: 22/)
  assert.match(result.content, /opened in the background/)
  assert.equal(result.metadata?.tabId, 22)

  chrome.tabs.get = async () => ({ id: 23, active: true })
  const explicit = await tabsTools.tabs_create(
    { url: "https://new.test/", active: true },
    makeCtx({
      tabs: makeTabs({
        createTab: async (_s: string, url: string, active: boolean) => {
          createCalls.push({ url, active })
          return 23
        },
      }),
    }).ctx,
  )
  assert.deepEqual(createCalls[1], { url: "https://new.test/", active: true })
  assert.doesNotMatch(explicit.content, /opened in the background/)
  await tabsTools.tabs_create({ url: "" }, makeCtx({ tabs: makeTabs({ createTab: async (_s: string, url: string) => { createCalls.push({ url }); return 24 } }) }).ctx)
  assert.equal(createCalls[2].url, "about:blank")
})

test("tabs_create swallows prepareCapture errors and tab lookup failures", async () => {
  const { ctx } = makeCtx({
    cdp: makeCdp({
      clearCapture: () => {
        throw new Error("no debugger")
      },
      enableRuntime: async () => {
        throw new Error("no debugger")
      },
    }),
    tabs: makeTabs({
      createTab: async (
        _sessionID: string,
        _url: string,
        _active: boolean,
        options: { beforeNavigate?: (tabId: number) => Promise<void> },
      ) => {
        await options?.beforeNavigate?.(30)
        return 30
      },
    }),
  })
  chrome.tabs.get = async () => {
    throw new Error("tab gone")
  }
  const result = await tabsTools.tabs_create({}, ctx)
  assert.match(result.content, /Tab created\. Tab ID: 30/)
  assert.doesNotMatch(result.content, /opened in the background/)
})

test("tabs_close requires a tab, asks and closes it", async () => {
  await assert.rejects(
    () => tabsTools.tabs_close({}, makeCtx().ctx),
    /Missing required parameter: tabId\./,
  )
  const closed: number[] = []
  const { ctx } = makeCtx({
    tabs: makeTabs({
      closeTab: async (_sessionID: string, tabId: number) => {
        closed.push(tabId)
      },
      snapshot: async () => ({
        groupId: 1,
        mainTabId: 2,
        tabs: [{ id: 2, title: "Remaining", url: "https://rem.test/", active: true }],
      }),
    }),
  })
  chrome.tabs.get = async (id: number) => ({ id, title: "To close", url: "https://close.test/" })
  const asked: any[] = []
  const result = await tabsTools.tabs_close(
    { tabId: 5 },
    makeCtx({
      tabs: ctx.tabs,
      ask: async (input: any) => {
        asked.push(input)
        return true
      },
    }).ctx,
  )
  assert.deepEqual(closed, [5])
  assert.equal(asked[0].title, "Close tab")
  assert.equal(asked[0].detail, "To close")
  assert.equal(asked[0].url, "https://close.test/")
  assert.match(result.content, /Tab 5 closed\. 1 remaining tab\(s\)\./)
  assert.match(result.content, /"availableTabs"/)

  chrome.tabs.get = async () => {
    throw new Error("gone")
  }
  let askedFallback: any
  await tabsTools.tabs_close(
    { tabId: 6 },
    makeCtx({
      tabs: ctx.tabs,
      ask: async (input: any) => {
        askedFallback = input
        return false
      },
    }).ctx,
  )
  assert.equal(askedFallback.detail, "Tab 6")
  assert.equal(askedFallback.url, undefined)

  const denied = await tabsTools.tabs_close(
    { tabId: 7 },
    makeCtx({ tabs: ctx.tabs, ask: async () => false }).ctx,
  )
  assert.match(denied.content, /Action denied by the user\. No tab was closed\./)
})

test("tabs_attach resolves the active tab and validates http(s)", async () => {
  chrome.tabs.query = async (query: any) => {
    if (query.active && query.lastFocusedWindow) {
      return [{ id: 11, title: "Active", url: "https://active.test/", active: true }]
    }
    return []
  }
  chrome.tabs.get = async (id: number) => ({ id, title: "Active", url: "https://active.test/" })
  const added: any[] = []
  const { ctx } = makeCtx({
    tabs: makeTabs({
      assertAttachable: async (_s: string, _id: number) => {},
      addTab: async (_s: string, id: number, options: any) => {
        added.push([id, options])
        return 1
      },
    }),
  })
  const result = await tabsTools.tabs_attach({}, ctx)
  assert.deepEqual(added[0], [11, { makeMain: true, activate: true }])
  assert.match(result.content, /Tab attached to this session's group\./)
  assert.equal(result.metadata?.tabId, 11)

  chrome.tabs.query = async () => []
  await assert.rejects(() => tabsTools.tabs_attach({}, makeCtx().ctx), /No active tab found to attach\./)

  chrome.tabs.get = async () => {
    throw new Error("gone")
  }
  await assert.rejects(
    () => tabsTools.tabs_attach({ tabId: 12 }, makeCtx().ctx),
    /Tab not found\./,
  )

  chrome.tabs.get = async (id: number) => ({ id, title: "Chrome", url: "chrome://settings" })
  await assert.rejects(
    () => tabsTools.tabs_attach({ tabId: 12 }, makeCtx().ctx),
    /Only http\(s\) tabs can be attached\./,
  )

  chrome.tabs.get = async (id: number) => ({ id, title: "Plain", url: "http://plain.test/" })
  const httpAdded: any[] = []
  await tabsTools.tabs_attach(
    { tabId: 13 },
    makeCtx({
      tabs: makeTabs({
        assertAttachable: async () => {},
        addTab: async (_s: string, id: number) => {
          httpAdded.push(id)
          return 1
        },
      }),
    }).ctx,
  )
  assert.deepEqual(httpAdded, [13])
})

test("tabs_attach runs assertAttachable first and honors denial", async () => {
  chrome.tabs.get = async (id: number) => ({ id, title: "Page", url: "https://page.test/" })
  let asked = 0
  await assert.rejects(
    () =>
      tabsTools.tabs_attach(
        { tabId: 14 },
        makeCtx({
          tabs: makeTabs({
            assertAttachable: async () => {
              throw new Error("other window")
            },
          }),
          ask: async () => {
            asked += 1
            return true
          },
        }).ctx,
      ),
    /other window/,
  )
  assert.equal(asked, 0)

  let payload: any
  const denied = await tabsTools.tabs_attach(
    { tabId: 14 },
    makeCtx({
      ask: async (input: any) => {
        payload = input
        return false
      },
    }).ctx,
  )
  assert.match(denied.content, /Attach denied by the user\./)
  assert.equal(payload.title, "Give the agent access to this tab")
  assert.equal(payload.detail, "Page")
  assert.equal(payload.url, "https://page.test/")
})

test("navigate validates direction, url and protocol", async () => {
  chrome.tabs.get = async (id: number) => ({ id, title: "T", url: "https://a.test/" })
  await assert.rejects(
    () => tabsTools.navigate({}, makeCtx().ctx),
    /Provide `url` or `direction` \(back\/forward\)\./,
  )
  await assert.rejects(
    () => tabsTools.navigate({ url: "http://[" }, makeCtx().ctx),
    /Invalid URL: http:\/\/\[/,
  )
  await assert.rejects(
    () => tabsTools.navigate({ url: "ftp://files.test/x" }, makeCtx().ctx),
    /Only http\(s\) navigation is allowed\./,
  )
})

test("navigate back and forward updates history and waits for load", async () => {
  let backCalls = 0
  let forwardCalls = 0
  chrome.__addTab({ id: 3, url: "https://a.test/", status: "complete", active: true })
  chrome.tabs.goBack = async (id: number) => {
    backCalls += 1
    const tab = chrome.__tabs.get(id)
    tab.url = "https://prev.test/"
  }
  chrome.tabs.goForward = async (id: number) => {
    forwardCalls += 1
    const tab = chrome.__tabs.get(id)
    tab.url = "https://next.test/"
  }

  const back = await tabsTools.navigate({ direction: "back", tabId: 3 }, makeCtx().ctx)
  assert.equal(backCalls, 1)
  assert.match(back.content, /Went back from https:\/\/a\.test\//)

  chrome.tabs.get = async (id: number) => {
    const tab = chrome.__tabs.get(id)
    if (!tab) throw new Error(`No tab with id: ${id}.`)
    return { ...tab }
  }
  const forward = await tabsTools.navigate({ direction: "forward", tabId: 3 }, makeCtx().ctx)
  assert.equal(forwardCalls, 1)
  assert.match(forward.content, /Went forward from https:\/\/prev\.test\//)
})

test("navigate asks for domain or action and updates the tab", async () => {
  chrome.__addTab({ id: 1, url: "https://a.test/", status: "complete", active: true })
  const updateCalls: any[] = []
  chrome.tabs.update = async (id: number, props: any) => {
    updateCalls.push([id, props])
    const tab = chrome.__tabs.get(id)
    Object.assign(tab, props)
    return { ...tab }
  }
  let asked: any
  const { ctx } = makeCtx({
    ask: async (input: any) => {
      asked = input
      return true
    },
  })
  const result = await tabsTools.navigate({ url: "b.test/path" }, ctx)
  assert.equal(asked.kind, "domain")
  assert.equal(asked.title, "Navigate from a.test to b.test")
  assert.equal(asked.fromDomain, "a.test")
  assert.equal(asked.toDomain, "b.test")
  assert.equal(asked.detail, "https://b.test/path")
  assert.deepEqual(updateCalls[0], [1, { url: "https://b.test/path" }])
  assert.match(result.content, /Navigated to https:\/\/b\.test\/path/)
  // Same domain: action kind, navigateTo title.
  chrome.__tabs.set(1, { id: 1, url: "https://b.test/start", status: "complete", active: true })
  asked = undefined
  await tabsTools.navigate({ url: "https://b.test/next" }, makeCtx({ ask: async (input: any) => { asked = input; return true } }).ctx)
  assert.equal(asked.kind, "action")
  assert.equal(asked.title, "Navigate to b.test")

  // Unknown previous host: action kind, empty fromDomain.
  chrome.__tabs.set(1, { id: 1, url: "about:blank", status: "complete", active: true })
  asked = undefined
  await tabsTools.navigate({ url: "https://c.test/" }, makeCtx({ ask: async (input: any) => { asked = input; return true } }).ctx)
  assert.equal(asked.kind, "action")
  assert.equal(asked.fromDomain, undefined)
  assert.equal(asked.toDomain, "c.test")

  const denied = await tabsTools.navigate(
    { url: "https://d.test/" },
    makeCtx({ ask: async () => false }).ctx,
  )
  assert.match(denied.content, /Navigation denied by the user\./)
})

test("navigate does not fail when the final tab lookup fails", async () => {
  chrome.__addTab({ id: 5, url: "https://a.test/", status: "complete", active: true })
  const baseGet = chrome.tabs.get.bind(chrome.tabs)
  let first = true
  chrome.tabs.get = async (id: number) => {
    if (first) {
      first = false
      return baseGet(id)
    }
    // before navigation lookup, then after waitForLoad / final lookup fail
    if (id === 5) throw new Error("closed")
    return baseGet(id)
  }
  const result = await tabsTools.navigate(
    { url: "https://e.test/", tabId: 5 },
    makeCtx({ tabs: makeTabs({ resolveTab: async () => ({ tabId: 5, groupId: 1 }) }) }).ctx,
  )
  assert.match(result.content, /Navigated to https:\/\/e\.test\//)
})

test("resize_window requires dimensions and a window", async () => {
  await assert.rejects(
    () => tabsTools.resize_window({}, makeCtx().ctx),
    /Provide width and height\./,
  )
  await assert.rejects(
    () => tabsTools.resize_window({ width: 0, height: 100 }, makeCtx().ctx),
    /Provide width and height\./,
  )
  let updated: any
  chrome.tabs.get = async (id: number) => ({ id, windowId: 9 })
  chrome.windows.update = async (windowId: number, props: any) => {
    updated = [windowId, props]
    return props
  }
  const result = await tabsTools.resize_window({ width: 800.4, height: 600.6 }, makeCtx().ctx)
  assert.deepEqual(updated, [9, { width: 800, height: 601 }])
  assert.match(result.content, /Window resized to 800x601\./)

  chrome.tabs.get = async (id: number) => ({ id, windowId: 0 })
  await assert.rejects(
    () => tabsTools.resize_window({ width: 800, height: 600 }, makeCtx().ctx),
    /Tab has no window\./,
  )
})
