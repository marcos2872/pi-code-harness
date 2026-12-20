import { en } from "../src/shared/i18n/en"

/**
 * Test helper: installs a fake `chrome` global and returns it. Every test file
 * runs in its own process (node --test), so mutating globals is safe.
 */
export function createFakeChrome(): any {
  const tabs = new Map<number, any>()
  const tabGroups = new Map<number, any>()
  const updatedListeners = new Set<Function>()
  const removedListeners = new Set<Function>()
  let nextTabId = 100
  let nextGroupId = 50

  const matches = (tab: any, query: any = {}) => {
    for (const [key, value] of Object.entries(query)) {
      if (key === "active" && Boolean(tab.active) !== Boolean(value)) return false
      if (key === "groupId" && tab.groupId !== value) return false
      if (key === "windowId" && tab.windowId !== value) return false
      if (key === "lastFocusedWindow") continue
      if (key === "currentWindow") continue
    }
    return true
  }

  const chrome: any = {
    __tabs: tabs,
    __tabGroups: tabGroups,
    __updatedListeners: updatedListeners,
    __removedListeners: removedListeners,
    __addTab(tab: any) {
      const id = tab.id ?? nextTabId++
      tabs.set(id, {
        id,
        title: "Tab",
        url: "https://example.test/",
        active: false,
        status: "complete",
        windowId: 1,
        ...tab,
      })
      return id
    },
    __addGroup(group: any) {
      const id = group.id ?? nextGroupId++
      tabGroups.set(id, { id, title: "pi", collapsed: false, ...group })
      return id
    },
    tabs: {
      get: async (id: number) => {
        const tab = tabs.get(id)
        if (!tab) throw new Error(`No tab with id: ${id}.`)
        return { ...tab }
      },
      query: async (query: any = {}) => {
        if (query.active && query.lastFocusedWindow) {
          const active = [...tabs.values()].find((tab) => tab.active)
          return active ? [{ ...active }] : []
        }
        return [...tabs.values()].filter((tab) => matches(tab, query)).map((tab) => ({ ...tab }))
      },
      update: async (id: number, props: any) => {
        const tab = tabs.get(id)
        if (!tab) throw new Error(`No tab with id: ${id}.`)
        Object.assign(tab, props)
        return { ...tab }
      },
      create: async (props: any = {}) => {
        const id = nextTabId++
        const tab = {
          id,
          url: props.url ?? "about:blank",
          title: "New Tab",
          active: props.active ?? true,
          status: "complete",
          windowId: props.windowId ?? 1,
          groupId: -1,
        }
        tabs.set(id, tab)
        return { ...tab }
      },
      remove: async (id: number) => {
        tabs.delete(id)
        for (const listener of removedListeners) listener(id)
      },
      goBack: async (id: number) => {
        const tab = tabs.get(id)
        if (tab) tab.url = tab.__backUrl ?? `${tab.url}#back`
      },
      goForward: async (id: number) => {
        const tab = tabs.get(id)
        if (tab) tab.url = tab.__forwardUrl ?? `${tab.url}#forward`
      },
      group: async (options: any) => {
        const groupId = options.groupId ?? nextGroupId++
        if (!tabGroups.has(groupId)) tabGroups.set(groupId, { id: groupId, title: "pi", collapsed: false })
        for (const tabId of options.tabIds ?? []) {
          const tab = tabs.get(tabId)
          if (tab) tab.groupId = groupId
        }
        return groupId
      },
      ungroup: async (id: number) => {
        const tab = tabs.get(id)
        if (tab) tab.groupId = -1
      },
      onUpdated: {
        addListener: (fn: Function) => updatedListeners.add(fn),
        removeListener: (fn: Function) => updatedListeners.delete(fn),
        hasListener: (fn: Function) => updatedListeners.has(fn),
      },
      onRemoved: {
        addListener: (fn: Function) => removedListeners.add(fn),
        removeListener: (fn: Function) => removedListeners.delete(fn),
      },
    },
    scripting: {
      executeScript: async () => [],
    },
    windows: {
      update: async (_id: number, props: any) => ({ ...props }),
      getLastFocused: async () => ({ id: 1 }),
    },
    runtime: {
      lastError: undefined,
      sendMessage: async () => undefined,
      onMessage: { addListener() {} },
    },
    downloads: {
      download: async () => 1,
    },
    tabGroups: {
      TAB_GROUP_ID_NONE: -1,
      get: async (id: number) => {
        const group = tabGroups.get(id)
        if (!group) throw new Error(`No group with id: ${id}.`)
        return { ...group }
      },
      update: async (id: number, props: any) => {
        const group = tabGroups.get(id)
        if (!group) throw new Error(`No group with id: ${id}.`)
        Object.assign(group, props)
        return { ...group }
      },
      query: async (query: any = {}) =>
        [...tabGroups.values()]
          .filter((group) => (query.title === undefined ? true : group.title === query.title))
          .map((group) => ({ ...group })),
      onRemoved: { addListener() {} },
    },
    storage: {
      session: {
        __data: {} as Record<string, unknown>,
        async get(key: string) {
          return { [key]: this.__data[key] }
        },
        async set(values: Record<string, unknown>) {
          Object.assign(this.__data, values)
        },
      },
    },
  }

  return chrome
}

export function installFakeChrome(): any {
  const chrome = createFakeChrome()
  globalThis.chrome = chrome
  return chrome
}

export function makeCdp(overrides: Record<string, any> = {}): any {
  return {
    clearCapture: () => {},
    enableRuntime: async () => {},
    enableNetwork: async () => {},
    enablePage: async () => {},
    screenshot: async () => "iVBORw0KGgo=",
    mouse: async () => {},
    key: async () => {},
    wheel: async () => {},
    text: async () => {},
    evaluate: async () => ({ value: undefined }),
    consoleMessages: () => [],
    networkRequests: () => [],
    clearConsole: () => {},
    clearNetwork: () => {},
    ...overrides,
  }
}

export function makeTabs(overrides: Record<string, any> = {}): any {
  return {
    snapshot: async () => ({
      groupId: 1,
      mainTabId: 1,
      tabs: [{ id: 1, title: "Example", url: "https://example.test/", active: true }],
    }),
    resolveTab: async (_sessionID: string, requested?: number) => ({
      tabId: requested ?? 1,
      groupId: 1,
    }),
    ensure: async () => ({ sessionID: "session-1", groupId: 1, mainTabId: 1 }),
    createTab: async () => 2,
    closeTab: async () => {},
    assertAttachable: async () => {},
    addTab: async () => 1,
    groupOf: async () => 1,
    ...overrides,
  }
}

export function makePermissions(overrides: Record<string, any> = {}): any {
  return {
    hostOf: (url?: string) => {
      if (!url) return ""
      try {
        return new URL(url).hostname
      } catch {
        return ""
      }
    },
    allowForSession: () => {},
    ...overrides,
  }
}

export function makeCtx(overrides: Record<string, any> = {}): any {
  const calls = {
    indicator: [] as unknown[][],
    hideIndicator: [] as unknown[],
    cursor: [] as unknown[][],
    ask: [] as any[],
    progress: [] as unknown[][],
  }
  const ctx: any = {
    sessionID: "session-1",
    signal: new AbortController().signal,
    cdp: makeCdp(),
    permissions: makePermissions(),
    tabs: makeTabs(),
    progress: (phase: string, detail?: string) => calls.progress.push([phase, detail]),
    indicator: async (tabId: number, status: string, busy?: boolean) => {
      calls.indicator.push([tabId, status, busy])
    },
    hideIndicator: async (tabId: number) => {
      calls.hideIndicator.push(tabId)
    },
    cursor: async (tabId: number, x: number, y: number, options?: unknown) => {
      calls.cursor.push([tabId, x, y, options])
    },
    ask: async (input: any) => {
      calls.ask.push(input)
      return true
    },
    ...overrides,
  }
  return { ctx, calls }
}

export function enKeys(): string[] {
  return Object.keys(en)
}
