/* Fake stateful chrome.* API para testes node:test do service worker. */

function clone<T>(value: T): T {
  if (value === undefined) return value
  try {
    return structuredClone(value)
  } catch {
    return value
  }
}

export function createEvent<T extends (...args: any[]) => any>() {
  const listeners = new Set<T>()
  return {
    addListener(fn: T) {
      listeners.add(fn)
    },
    removeListener(fn: T) {
      listeners.delete(fn)
    },
    hasListener(fn: T) {
      return listeners.has(fn)
    },
    emit(...args: Parameters<T>) {
      for (const fn of [...listeners]) {
        try {
          fn(...args)
        } catch {
          // listeners de teste nunca devem derrubar o emit
        }
      }
    },
    listeners(): T[] {
      return [...listeners]
    },
  }
}

export type ChromeState = ReturnType<typeof installChrome>

export function installChrome() {
  let lastError: { message: string } | undefined

  const events = {
    debuggerEvent: createEvent<(source: any, method: string, params: any) => void>(),
    debuggerDetach: createEvent<(source: any, reason?: string) => void>(),
    tabUpdated: createEvent<(tabId: number, changeInfo: any, tab: any) => void>(),
    tabRemoved: createEvent<(tabId: number, info: any) => void>(),
    groupRemoved: createEvent<(group: any) => void>(),
    groupUpdated: createEvent<(group: any) => void>(),
    message: createEvent<(message: any, sender: any, sendResponse: (response?: any) => void) => boolean | void>(),
    startup: createEvent<() => void>(),
    installed: createEvent<(details: any) => void>(),
    alarm: createEvent<(alarm: any) => void>(),
  }

  const state = {
    events,
    tabs: new Map<number, any>(),
    groups: new Map<number, any>(),
    windows: new Map<number, any>([[1, { id: 1, focused: true, width: 1200, height: 800 }]]),
    storage: {} as Record<string, unknown>,
    nextTabId: 1000,
    nextGroupId: 1,
    calls: {
      tabsCreate: [] as any[],
      tabsGet: [] as number[],
      tabsUpdate: [] as any[],
      tabsGroup: [] as any[],
      tabsUngroup: [] as any[],
      tabsRemove: [] as any[],
      tabsQuery: [] as any[],
      tabGroupsGet: [] as number[],
      tabGroupsUpdate: [] as any[],
      tabGroupsQuery: [] as any[],
      windowsGetLastFocused: 0,
      windowsUpdate: [] as any[],
      debuggerAttach: [] as any[],
      debuggerDetach: [] as any[],
      debuggerSendCommand: [] as any[],
      scripting: [] as any[],
      alarmsCreate: [] as any[],
      offscreenCreate: [] as any[],
      runtimeSendMessage: [] as any[],
      downloads: [] as any[],
      goBack: [] as number[],
      goForward: [] as number[],
    },
    debuggerAttached: new Set<number>(),
    debuggerResponses: new Map<string, any>(),
    offscreenDocument: false,
    offscreenHasError: false,
    offscreenCreateError: undefined as Error | undefined,
    runtimeSendMessageResult: { data: "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" } as any,
    impl: {
      debuggerAttach: null as null | ((spec: any, version: string, cb: () => void) => void),
      debuggerDetach: null as null | ((spec: any, cb: () => void) => void),
      debuggerSendCommand:
        null as null | ((spec: any, method: string, params: any, cb: (result?: any) => void) => void),
      tabsGet: null as null | ((tabId: number) => Promise<any>),
      tabsQuery: null as null | ((query: any) => Promise<any[]>),
      tabsCreate: null as null | ((props: any) => Promise<any>),
      tabsUpdate: null as null | ((tabId: number, props: any) => Promise<any>),
      tabsGroup: null as null | ((options: any) => Promise<number>),
      tabGroupsGet: null as null | ((groupId: number) => Promise<any>),
      tabGroupsQuery: null as null | ((query: any) => Promise<any[]>),
      windowsGetLastFocused: null as null | (() => Promise<any>),
      executeScript: null as null | ((injection: any) => any),
    },
    setLastError(message?: string) {
      lastError = message ? { message } : undefined
    },
    reset() {
      state.tabs.clear()
      state.groups.clear()
      state.windows.clear()
      state.windows.set(1, { id: 1, focused: true, width: 1200, height: 800 })
      state.storage = {}
      state.nextTabId = 1000
      state.nextGroupId = 1
      for (const key of Object.keys(state.calls) as Array<keyof typeof state.calls>) {
        const value = state.calls[key]
        if (Array.isArray(value)) value.length = 0
        else (state.calls as any)[key] = 0
      }
      state.debuggerAttached.clear()
      state.debuggerResponses.clear()
      state.offscreenDocument = false
      state.offscreenHasError = false
      state.offscreenCreateError = undefined
      state.runtimeSendMessageResult = { data: "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" }
      state.impl.debuggerAttach = null
      state.impl.debuggerDetach = null
      state.impl.debuggerSendCommand = null
      state.impl.tabsGet = null
      state.impl.tabsQuery = null
      state.impl.tabsCreate = null
      state.impl.tabsUpdate = null
      state.impl.tabsGroup = null
      state.impl.tabGroupsGet = null
      state.impl.tabGroupsQuery = null
      state.impl.windowsGetLastFocused = null
      state.impl.executeScript = null
      lastError = undefined
    },
    addTab(tab: Record<string, any>) {
      const id = typeof tab.id === "number" ? tab.id : state.nextTabId++
      if (id >= state.nextTabId) state.nextTabId = id + 1
      const full = {
        id,
        windowId: 1,
        url: "about:blank",
        title: "",
        active: false,
        groupId: -1,
        status: "complete",
        ...tab,
      }
      state.tabs.set(id, full)
      return full
    },
    addGroup(group: Record<string, any>) {
      const id = typeof group.id === "number" ? group.id : state.nextGroupId++
      if (id >= state.nextGroupId) state.nextGroupId = id + 1
      const full = {
        id,
        title: "",
        color: "blue",
        collapsed: false,
        windowId: 1,
        ...group,
      }
      state.groups.set(id, full)
      return full
    },
    failNextTabsGet(tabId?: number) {
      const previous = state.impl.tabsGet
      state.impl.tabsGet = previous
        ? async (id) => {
            if (tabId === undefined || id === tabId) throw new Error(`No tab with id: ${id}.`)
            return previous(id)
          }
        : async (id) => {
            if (tabId === undefined || id === tabId) throw new Error(`No tab with id: ${id}.`)
            const tab = state.tabs.get(id)
            if (!tab) throw new Error(`No tab with id: ${id}.`)
            return clone(tab)
          }
    },
    addTabGroup(groupId: number, tab: Record<string, any>) {
      return state.addTab({ ...tab, groupId })
    },
  }

  const chromeFake: any = {
    runtime: {
      id: "test-extension-id",
      get lastError() {
        return lastError
      },
      set lastError(value: { message: string } | undefined) {
        lastError = value
      },
      onMessage: events.message,
      onStartup: events.startup,
      onInstalled: events.installed,
      sendMessage(message: any) {
        state.calls.runtimeSendMessage.push(message)
        return Promise.resolve(state.runtimeSendMessageResult)
      },
    },
    debugger: {
      onEvent: events.debuggerEvent,
      onDetach: events.debuggerDetach,
      attach(spec: any, version: string, cb: () => void) {
        state.calls.debuggerAttach.push({ spec: clone(spec), version })
        if (state.impl.debuggerAttach) {
          state.impl.debuggerAttach(spec, version, cb)
          return
        }
        const tabId = spec?.tabId
        if (typeof tabId === "number") state.debuggerAttached.add(tabId)
        cb()
      },
      detach(spec: any, cb: () => void) {
        state.calls.debuggerDetach.push({ spec: clone(spec) })
        if (state.impl.debuggerDetach) {
          state.impl.debuggerDetach(spec, cb)
          return
        }
        if (typeof spec?.tabId === "number") state.debuggerAttached.delete(spec.tabId)
        cb()
      },
      sendCommand(spec: any, method: string, params: any, cb: (result?: any) => void) {
        state.calls.debuggerSendCommand.push({ spec: clone(spec), method, params: clone(params) })
        if (state.impl.debuggerSendCommand) {
          state.impl.debuggerSendCommand(spec, method, params, cb)
          return
        }
        const handler = state.debuggerResponses.get(method)
        if (typeof handler === "function") {
          try {
            const result = handler(params, spec)
            cb(result)
          } catch (error) {
            lastError = { message: error instanceof Error ? error.message : String(error) }
            cb()
            lastError = undefined
          }
          return
        }
        if (handler instanceof Error) {
          lastError = { message: handler.message }
          cb()
          lastError = undefined
          return
        }
        if (handler !== undefined) {
          cb(clone(handler))
          return
        }
        if (method === "Page.getFrameTree") {
          cb({ frameTree: { frame: { id: "frame-1", loaderId: "loader-1", url: "https://example.com/" } } })
          return
        }
        if (method === "Page.captureScreenshot") {
          cb({ data: "iVBORw0KGgo=" })
          return
        }
        if (method === "Runtime.evaluate") {
          cb({ result: { type: "undefined" } })
          return
        }
        cb({})
      },
    },
    tabs: {
      onUpdated: events.tabUpdated,
      onRemoved: events.tabRemoved,
      async get(tabId: number) {
        state.calls.tabsGet.push(tabId)
        if (state.impl.tabsGet) return state.impl.tabsGet(tabId)
        const tab = state.tabs.get(tabId)
        if (!tab) throw new Error(`No tab with id: ${tabId}.`)
        return clone(tab)
      },
      async query(query: any = {}) {
        state.calls.tabsQuery.push(clone(query))
        if (state.impl.tabsQuery) return state.impl.tabsQuery(query)
        return [...state.tabs.values()]
          .filter((tab) => {
            if (query.groupId !== undefined && tab.groupId !== query.groupId) return false
            if (query.windowId !== undefined && tab.windowId !== query.windowId) return false
            if (query.active !== undefined && Boolean(tab.active) !== Boolean(query.active)) return false
            if (query.lastFocusedWindow === true && tab.windowId !== 1) return false
            if (query.id !== undefined && tab.id !== query.id) return false
            return true
          })
          .map((tab) => clone(tab))
      },
      async create(props: any = {}) {
        state.calls.tabsCreate.push(clone(props))
        if (state.impl.tabsCreate) return state.impl.tabsCreate(props)
        const tab = state.addTab({
          windowId: props.windowId ?? 1,
          url: props.url ?? "",
          active: props.active ?? false,
          title: props.title ?? "",
        })
        if (tab.active) {
          for (const other of state.tabs.values()) {
            if (other.id !== tab.id && other.windowId === tab.windowId) other.active = false
          }
        }
        return clone(tab)
      },
      async update(tabId: number, props: any = {}) {
        state.calls.tabsUpdate.push({ tabId, props: clone(props) })
        if (state.impl.tabsUpdate) return state.impl.tabsUpdate(tabId, props)
        const tab = state.tabs.get(tabId)
        if (!tab) throw new Error(`No tab with id: ${tabId}.`)
        if (props.url !== undefined) {
          tab.url = props.url
          tab.pendingUrl = undefined
          tab.status = "complete"
        }
        if (props.active === true) {
          for (const other of state.tabs.values()) {
            if (other.id !== tabId && other.windowId === tab.windowId) other.active = false
          }
          tab.active = true
        } else if (props.active === false) {
          tab.active = false
        }
        for (const [key, value] of Object.entries(props)) {
          if (key !== "url" && key !== "active") (tab as any)[key] = value
        }
        return clone(tab)
      },
      async group(options: any) {
        state.calls.tabsGroup.push(clone(options))
        if (state.impl.tabsGroup) return state.impl.tabsGroup(options)
        const tabIds = Array.isArray(options.tabIds) ? options.tabIds : [options.tabIds]
        let groupId = options.groupId
        if (groupId === undefined) {
          groupId = state.nextGroupId++
          const first = state.tabs.get(tabIds[0])
          state.groups.set(groupId, {
            id: groupId,
            title: "",
            color: "blue",
            collapsed: false,
            windowId: first?.windowId ?? 1,
          })
        } else if (!state.groups.has(groupId)) {
          throw new Error(`No group with id: ${groupId}.`)
        }
        for (const tabId of tabIds) {
          const tab = state.tabs.get(tabId)
          if (!tab) throw new Error(`No tab with id: ${tabId}.`)
          tab.groupId = groupId
          const group = state.groups.get(groupId)
          if (group) group.windowId = tab.windowId
        }
        return groupId
      },
      async ungroup(tabIds: number | number[]) {
        const ids = Array.isArray(tabIds) ? tabIds : [tabIds]
        state.calls.tabsUngroup.push(clone(ids))
        for (const tabId of ids) {
          const tab = state.tabs.get(tabId)
          if (tab) tab.groupId = -1
        }
      },
      async remove(tabIds: number | number[]) {
        const ids = Array.isArray(tabIds) ? tabIds : [tabIds]
        state.calls.tabsRemove.push(clone(ids))
        for (const tabId of ids) {
          const tab = state.tabs.get(tabId)
          if (!tab) continue
          state.tabs.delete(tabId)
          events.tabRemoved.emit(tabId, { windowId: tab.windowId, isWindowClosing: false })
        }
      },
      async goBack(tabId: number) {
        state.calls.goBack.push(tabId)
      },
      async goForward(tabId: number) {
        state.calls.goForward.push(tabId)
      },
    },
    tabGroups: {
      TAB_GROUP_ID_NONE: -1,
      onRemoved: events.groupRemoved,
      onUpdated: events.groupUpdated,
      async get(groupId: number) {
        state.calls.tabGroupsGet.push(groupId)
        if (state.impl.tabGroupsGet) return state.impl.tabGroupsGet(groupId)
        const group = state.groups.get(groupId)
        if (!group) throw new Error(`No group with id: ${groupId}.`)
        return clone(group)
      },
      async update(groupId: number, props: any = {}) {
        state.calls.tabGroupsUpdate.push({ groupId, props: clone(props) })
        const group = state.groups.get(groupId)
        if (!group) throw new Error(`No group with id: ${groupId}.`)
        Object.assign(group, props)
        return clone(group)
      },
      async query(query: any = {}) {
        state.calls.tabGroupsQuery.push(clone(query))
        if (state.impl.tabGroupsQuery) return state.impl.tabGroupsQuery(query)
        return [...state.groups.values()]
          .filter((group) => {
            if (query.title !== undefined && group.title !== query.title) return false
            if (query.windowId !== undefined && group.windowId !== query.windowId) return false
            if (query.collapsed !== undefined && group.collapsed !== query.collapsed) return false
            return true
          })
          .map((group) => clone(group))
      },
    },
    windows: {
      async getLastFocused() {
        state.calls.windowsGetLastFocused += 1
        if (state.impl.windowsGetLastFocused) return state.impl.windowsGetLastFocused()
        const focused = [...state.windows.values()].find((win) => win.focused) ?? state.windows.values().next().value
        if (!focused) throw new Error("No window")
        return clone(focused)
      },
      async update(windowId: number, props: any = {}) {
        state.calls.windowsUpdate.push({ windowId, props: clone(props) })
        const win = state.windows.get(windowId)
        if (!win) throw new Error(`No window with id: ${windowId}.`)
        Object.assign(win, props)
        return clone(win)
      },
    },
    storage: {
      session: {
        async get(key?: string | string[] | null) {
          if (key === undefined || key === null) return clone(state.storage)
          if (typeof key === "string") return { [key]: clone(state.storage[key]) }
          const result: Record<string, unknown> = {}
          for (const item of key) result[item] = clone(state.storage[item])
          return result
        },
        async set(items: Record<string, unknown>) {
          for (const [key, value] of Object.entries(items)) {
            state.storage[key] = clone(value)
          }
        },
      },
    },
    scripting: {
      async executeScript(injection: any) {
        state.calls.scripting.push(injection)
        if (state.impl.executeScript) return state.impl.executeScript(injection)
        return []
      },
    },
    alarms: {
      onAlarm: events.alarm,
      create(name: string, info: any) {
        state.calls.alarmsCreate.push({ name, info: clone(info) })
      },
    },
    offscreen: {
      async hasDocument() {
        if (state.offscreenHasError) throw new Error("offscreen unavailable")
        return state.offscreenDocument
      },
      async createDocument(options: any) {
        state.calls.offscreenCreate.push(clone(options))
        if (state.offscreenCreateError) throw state.offscreenCreateError
        state.offscreenDocument = true
      },
    },
    downloads: {
      async download(options: any) {
        state.calls.downloads.push(clone(options))
        return 1
      },
    },
  }

  ;(globalThis as any).chrome = chromeFake
  return state
}

export async function settle(rounds = 5): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
}

export async function waitFor(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out")
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
}
