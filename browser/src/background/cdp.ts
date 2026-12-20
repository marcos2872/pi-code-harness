import { t } from "../shared/i18n/runtime"

export interface ConsoleEntry {
  type: string
  text: string
  timestamp: number
  url?: string
  lineNumber?: number
  columnNumber?: number
  stackTrace?: string
  domain: string
}

export interface NetworkEntry {
  requestId: string
  url: string
  method: string
  status?: number
  failed?: string
  domain: string
  timestamp: number
  /** Headers só em memória (nunca em disco); o relay mostra quando pedido. */
  requestHeaders?: Record<string, string>
  responseHeaders?: Record<string, string>
}

/** Máximo de headers guardados por requisição (evita buffer inflado). */
const MAX_HEADERS = 40

function guardarHeaders(headers: unknown): Record<string, string> | undefined {
  if (!headers || typeof headers !== "object") return undefined
  const pares: Record<string, string> = {}
  let total = 0
  for (const [chave, valor] of Object.entries(headers as Record<string, unknown>)) {
    if (typeof valor !== "string") continue
    pares[chave.toLowerCase()] = valor
    if (++total >= MAX_HEADERS) break
  }
  return total > 0 ? pares : undefined
}

interface TabState {
  attached: boolean
  attaching?: Promise<void>
  runtime: boolean
  log: boolean
  network: boolean
  page: boolean
  /** Emulação de foco ativa (aba em segundo plano recebendo input). */
  focusEmulated: boolean
  mainFrameId: string
  domain: string
  url: string
  loaderId: string
  console: ConsoleEntry[]
  networkEntries: NetworkEntry[]
  networkById: Map<string, NetworkEntry>
}

const MAX_CONSOLE = 500
const MAX_NETWORK = 500
const COMMAND_TIMEOUT_MS = 20_000
const ATTACH_TIMEOUT_MS = 10_000

function domainOf(url: string | undefined): string {
  if (!url) return ""
  try {
    return new URL(url).hostname
  } catch {
    return ""
  }
}

function formatConsoleArg(arg: unknown): string {
  const item = arg as {
    type?: string
    value?: unknown
    description?: string
    subtype?: string
    preview?: {
      description?: string
      properties?: Array<{ name?: string; type?: string; value?: string }>
    }
  }
  if (item.value !== undefined) {
    return typeof item.value === "string" ? item.value : JSON.stringify(item.value)
  }
  if (item.type === "undefined") return "undefined"
  if (item.type === "object" && item.subtype === "null") return "null"
  if (item.preview?.properties) {
    const props = item.preview.properties
      .map((prop) => `${prop.name ?? "?"}: ${prop.value ?? prop.type ?? ""}`)
      .join(", ")
    const desc = item.preview.description ?? item.description ?? "Object"
    return `${desc} {${props}}`
  }
  return item.description ?? item.type ?? ""
}

export class Cdp {
  private tabs = new Map<number, TabState>()

  private state(tabId: number): TabState {
    let state = this.tabs.get(tabId)
    if (!state) {
      state = {
        attached: false,
        runtime: false,
        log: false,
        network: false,
        page: false,
        focusEmulated: false,
        mainFrameId: "",
        domain: "",
        url: "",
        loaderId: "",
        console: [],
        networkEntries: [],
        networkById: new Map(),
      }
      this.tabs.set(tabId, state)
    }
    return state
  }

  constructor() {
    chrome.debugger.onEvent.addListener((source, method, params) => {
      if (source.tabId === undefined) return
      this.onEvent(source.tabId, method, params as Record<string, unknown>)
    })
    chrome.debugger.onDetach.addListener((source) => {
      if (source.tabId === undefined) return
      const state = this.tabs.get(source.tabId)
      if (state) this.resetAttached(state)
    })
    chrome.tabs.onRemoved.addListener((tabId) => {
      this.tabs.delete(tabId)
    })
  }

  private resetAttached(state: TabState): void {
    state.attached = false
    state.runtime = false
    state.log = false
    state.network = false
    state.page = false
    state.focusEmulated = false
  }

  private resetCapture(state: TabState): void {
    state.console = []
    state.networkEntries = []
    state.networkById.clear()
  }

  async attach(tabId: number): Promise<void> {
    const state = this.state(tabId)
    if (state.attached) return
    if (state.attaching) return state.attaching
    state.attaching = new Promise<void>((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        reject(new Error(t("cdp.attachFailed", { error: "timeout" })))
      }, ATTACH_TIMEOUT_MS)
      chrome.debugger.attach({ tabId }, "1.3", () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        const error = chrome.runtime.lastError?.message
        if (error) {
          reject(
            new Error(
              error.includes("Another debugger")
                ? t("cdp.devtoolsOpen")
                : t("cdp.attachFailed", { error }),
            ),
          )
          return
        }
        state.attached = true
        resolve()
      })
    }).finally(() => {
      state.attaching = undefined
    })
    return state.attaching
  }

  async detach(tabId: number): Promise<void> {
    const state = this.tabs.get(tabId)
    if (!state?.attached) return
    await new Promise<void>((resolve) => {
      chrome.debugger.detach({ tabId }, () => {
        void chrome.runtime.lastError
        this.resetAttached(state)
        resolve()
      })
    })
  }

  async detachAll(): Promise<void> {
    await Promise.all([...this.tabs.keys()].map((tabId) => this.detach(tabId)))
  }

  async command<T = unknown>(
    tabId: number,
    method: string,
    params?: Record<string, unknown>,
    timeoutMs = COMMAND_TIMEOUT_MS,
  ): Promise<T> {
    await this.attach(tabId)
    return new Promise<T>((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        reject(new Error(`${method}: timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      chrome.debugger.sendCommand({ tabId }, method, params ?? {}, (result) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        const error = chrome.runtime.lastError?.message
        if (error) {
          this.onCommandError(tabId, error)
          reject(new Error(`${method}: ${error}`))
          return
        }
        resolve(result as T)
      })
    })
  }

  private onCommandError(tabId: number, error: string): void {
    if (/not attached|No tab with given id|Target closed|Session with given id not found|detached/i.test(error)) {
      const state = this.tabs.get(tabId)
      if (state) this.resetAttached(state)
    }
  }

  async enableRuntime(tabId: number): Promise<void> {
    const state = this.state(tabId)
    if (!state.runtime) {
      await this.command(tabId, "Runtime.enable")
      state.runtime = true
    }
    if (!state.log) {
      try {
        await this.command(tabId, "Log.enable")
        state.log = true
      } catch {
        // Log domain é opcional (captura 404/CORS/CSP); não bloqueia a tool.
      }
    }
  }

  async enablePage(tabId: number): Promise<void> {
    const state = this.state(tabId)
    if (state.page) return
    await this.command(tabId, "Page.enable")
    try {
      const tree = await this.command<{
        frameTree?: { frame?: { id?: string; loaderId?: string; url?: string } }
      }>(tabId, "Page.getFrameTree")
      const frame = tree?.frameTree?.frame
      if (frame?.id) state.mainFrameId = frame.id
      if (frame?.loaderId && !state.loaderId) state.loaderId = frame.loaderId
      if (frame?.url && !state.url) {
        state.url = frame.url
        const domain = domainOf(frame.url)
        if (domain) state.domain = domain
      }
    } catch {
      // getFrameTree é só um atalho para saber o frame principal.
    }
    state.page = true
  }

  async enableNetwork(tabId: number): Promise<void> {
    const state = this.state(tabId)
    if (state.network) return
    await this.command(tabId, "Network.enable")
    state.network = true
  }

  /**
   * Emula foco no documento para que a aba aceite input mesmo em segundo
   * plano — é o que permite agir sem trazer a aba (e a janela) para frente.
   * A emulação é por documento, então é reaplicada após cada navegação.
   */
  async enableFocusEmulation(tabId: number): Promise<void> {
    const state = this.state(tabId)
    if (state.focusEmulated) return
    await this.enablePage(tabId)
    await this.command(tabId, "Emulation.setFocusEmulationEnabled", { enabled: true })
    state.focusEmulated = true
  }

  async evaluate(
    tabId: number,
    expression: string,
    options: { awaitPromise?: boolean; timeoutMs?: number } = {},
  ): Promise<{ value: unknown; exception?: string }> {
    await this.enablePage(tabId)
    await this.enableRuntime(tabId)
    const result = await this.command<{
      result?: {
        type?: string
        subtype?: string
        className?: string
        value?: unknown
        description?: string
        unserializableValue?: string
        objectId?: string
      }
      exceptionDetails?: { text?: string; exception?: { description?: string } }
    }>(tabId, "Runtime.evaluate", {
      expression,
      awaitPromise: options.awaitPromise ?? true,
      returnByValue: false,
      userGesture: true,
      timeout: options.timeoutMs,
    })
    if (result.exceptionDetails) {
      return {
        value: undefined,
        exception:
          result.exceptionDetails.exception?.description ??
          result.exceptionDetails.text ??
          t("cdp.jsUnknownError"),
      }
    }
    const remote = result.result
    if (!remote || remote.type === "undefined") return { value: undefined }
    if (remote.unserializableValue !== undefined) return { value: remote.unserializableValue }
    if ("value" in remote) return { value: remote.value }
    if (remote.type === "object" && remote.subtype === "null") return { value: null }
    if (remote.type === "object" && remote.subtype === "node") {
      return { value: remote.description ?? "[node]" }
    }
    if (remote.type === "function") return { value: remote.description ?? "[function]" }
    if (!remote.objectId) return { value: remote.description ?? undefined }
    try {
      const serialized = await this.command<{ result?: { value?: unknown } }>(
        tabId,
        "Runtime.callFunctionOn",
        {
          objectId: remote.objectId,
          functionDeclaration: `function () {
            try {
              const seen = new WeakSet();
              const json = JSON.stringify(this, (key, value) => {
                if (typeof value === "object" && value !== null) {
                  if (seen.has(value)) return "[Circular]";
                  seen.add(value);
                }
                return value;
              });
              return json === undefined ? String(this) : json;
            } catch (error) {
              return String(this);
            }
          }`,
          returnByValue: true,
          awaitPromise: true,
        },
      )
      const raw = serialized.result?.value
      if (typeof raw === "string") {
        if (raw === "{}" && remote.description && remote.description !== "Object") {
          return { value: remote.description }
        }
        try {
          return { value: JSON.parse(raw) }
        } catch {
          return { value: raw }
        }
      }
      return { value: raw }
    } catch {
      return { value: remote.description ?? undefined }
    }
  }

  async screenshot(
    tabId: number,
    options: { clip?: { x: number; y: number; width: number; height: number; scale?: number } } = {},
  ): Promise<string> {
    await this.enablePage(tabId)
    await this.revealGroup(tabId)
    const base = {
      format: "png",
      captureBeyondViewport: false,
      ...(options.clip ? { clip: options.clip } : {}),
    }
    // `fromSurface: true` exige uma superfície renderizada; em aba de segundo
    // plano pode falhar, então tentamos a captura da viewport como fallback.
    let lastError: unknown
    for (const fromSurface of [true, false]) {
      try {
        const result = await this.command<{ data?: string }>(tabId, "Page.captureScreenshot", {
          ...base,
          fromSurface,
        })
        if (result?.data) return result.data
        lastError = new Error(t("cdp.noImage"))
      } catch (error) {
        lastError = error
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error(t("cdp.noScreenshot"))
  }

  /** Aba dentro de grupo colapsado não é renderizada; expandir não muda o foco. */
  private async revealGroup(tabId: number): Promise<void> {
    const tab = await chrome.tabs.get(tabId).catch(() => undefined)
    const groupId = tab?.groupId
    if (groupId === undefined || groupId === chrome.tabGroups.TAB_GROUP_ID_NONE) return
    const group = await chrome.tabGroups.get(groupId).catch(() => undefined)
    if (!group?.collapsed) return
    await chrome.tabGroups.update(groupId, { collapsed: false }).catch(() => undefined)
  }

  async mouse(
    tabId: number,
    type: "mousePressed" | "mouseReleased" | "mouseMoved",
    x: number,
    y: number,
    options: { button?: "left" | "right" | "middle"; clickCount?: number; modifiers?: number } = {},
  ): Promise<void> {
    await this.enableFocusEmulation(tabId)
    await this.command(tabId, "Input.dispatchMouseEvent", {
      type,
      x,
      y,
      button: options.button ?? "left",
      clickCount: options.clickCount ?? 1,
      modifiers: options.modifiers ?? 0,
    })
  }

  async key(
    tabId: number,
    type: "keyDown" | "keyUp",
    key: string,
    options: {
      code?: string
      windowsVirtualKeyCode?: number
      modifiers?: number
      text?: string
    } = {},
  ): Promise<void> {
    await this.enableFocusEmulation(tabId)
    await this.command(tabId, "Input.dispatchKeyEvent", {
      type,
      key,
      code: options.code ?? key,
      windowsVirtualKeyCode: options.windowsVirtualKeyCode,
      modifiers: options.modifiers ?? 0,
      ...(options.text !== undefined ? { text: options.text } : {}),
    })
  }

  async wheel(tabId: number, x: number, y: number, deltaX: number, deltaY: number): Promise<void> {
    await this.enableFocusEmulation(tabId)
    await this.command(tabId, "Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x,
      y,
      deltaX,
      deltaY,
    })
  }

  async text(tabId: number, value: string): Promise<void> {
    await this.enableFocusEmulation(tabId)
    await this.command(tabId, "Input.insertText", { text: value })
  }

  consoleMessages(tabId: number): ConsoleEntry[] {
    return this.state(tabId).console
  }

  clearConsole(tabId: number): void {
    this.state(tabId).console = []
  }

  networkRequests(tabId: number): NetworkEntry[] {
    return this.state(tabId).networkEntries
  }

  clearNetwork(tabId: number): void {
    const state = this.state(tabId)
    state.networkEntries = []
    state.networkById.clear()
  }

  /** Limpa console e rede antes de uma navegação nova (evita dados da página anterior). */
  clearCapture(tabId: number): void {
    this.resetCapture(this.state(tabId))
  }

  private onEvent(tabId: number, method: string, params: Record<string, unknown>): void {
    const state = this.state(tabId)
    if (method === "Runtime.consoleAPICalled") {
      const args = Array.isArray(params.args) ? params.args : []
      const text = args.map(formatConsoleArg).join(" ")
      this.pushConsole(state, {
        type: typeof params.type === "string" ? params.type : "log",
        text,
        timestamp: typeof params.timestamp === "number" ? params.timestamp : Date.now(),
      })
      return
    }
    if (method === "Runtime.exceptionThrown") {
      const details = params.exceptionDetails as
        | { text?: string; exception?: { description?: string }; url?: string; lineNumber?: number }
        | undefined
      this.pushConsole(state, {
        type: "exception",
        text: details?.exception?.description ?? details?.text ?? "Exception",
        timestamp: Date.now(),
        url: details?.url,
        lineNumber: details?.lineNumber,
      })
      return
    }
    if (method === "Log.entryAdded") {
      const entry = params.entry as
        | {
            source?: string
            level?: string
            text?: string
            url?: string
            lineNumber?: number
            timestamp?: number
          }
        | undefined
      if (!entry) return
      const level =
        entry.level === "error" ? "error" : entry.level === "warning" ? "warning" : "log"
      this.pushConsole(state, {
        type: level,
        text: entry.text ?? "",
        timestamp: typeof entry.timestamp === "number" ? entry.timestamp : Date.now(),
        url: entry.url,
        lineNumber: entry.lineNumber,
      })
      return
    }
    if (method === "Page.javascriptDialogOpening") {
      const type = typeof params.type === "string" ? params.type : "alert"
      const message = typeof params.message === "string" ? params.message : ""
      this.pushConsole(state, {
        type: "dialog",
        text: `[${type}] ${message}`,
        timestamp: Date.now(),
      })
      // Diálogo aberto bloqueia a página e os comandos CDP: descarta em vez de travar.
      chrome.debugger.sendCommand(
        { tabId },
        "Page.handleJavaScriptDialog",
        { accept: false },
        () => {
          void chrome.runtime.lastError
        },
      )
      return
    }
    if (method === "Page.frameStartedLoading") {
      const frameId = typeof params.frameId === "string" ? params.frameId : ""
      if (!state.mainFrameId || frameId === state.mainFrameId) this.resetCapture(state)
      return
    }
    if (method === "Page.frameNavigated") {
      const frame = params.frame as
        | { id?: string; url?: string; parentId?: string; loaderId?: string }
        | undefined
      if (!frame?.parentId) {
        // Documento novo: a emulação de foco não sobrevive à navegação.
        state.focusEmulated = false
        if (frame?.id) state.mainFrameId = frame.id
        if (frame?.loaderId) state.loaderId = frame.loaderId
        if (frame?.url) {
          state.url = frame.url
          const next = domainOf(frame.url)
          if (next) state.domain = next
        }
      }
      return
    }
    if (method === "Network.requestWillBeSent") {
      const request = params.request as
        | { url?: string; method?: string; headers?: unknown }
        | undefined
      const requestId = String(params.requestId ?? "")
      const url = request?.url ?? ""
      const redirect = params.redirectResponse as
        | { status?: number; headers?: unknown }
        | undefined
      const existing = state.networkById.get(requestId)
      if (existing) {
        existing.url = url
        existing.method = request?.method ?? existing.method
        existing.domain = domainOf(url)
        existing.timestamp = Date.now()
        existing.requestHeaders = guardarHeaders(request?.headers)
        existing.failed = undefined
        if (typeof redirect?.status === "number") existing.status = redirect.status
        const redirectHeaders = guardarHeaders(redirect?.headers)
        if (redirectHeaders) existing.responseHeaders = redirectHeaders
        return
      }
      const entry: NetworkEntry = {
        requestId,
        url,
        method: request?.method ?? "GET",
        domain: domainOf(url),
        timestamp: Date.now(),
        requestHeaders: guardarHeaders(request?.headers),
      }
      state.networkEntries.push(entry)
      state.networkById.set(requestId, entry)
      if (state.networkEntries.length > MAX_NETWORK) {
        const removed = state.networkEntries.shift()
        if (removed) state.networkById.delete(removed.requestId)
      }
      return
    }
    if (method === "Network.responseReceived") {
      const response = params.response as { status?: number; headers?: unknown } | undefined
      const entry = state.networkById.get(String(params.requestId ?? ""))
      if (entry) {
        if (typeof response?.status === "number") entry.status = response.status
        const headers = guardarHeaders(response?.headers)
        if (headers) entry.responseHeaders = headers
      }
      return
    }
    if (method === "Network.loadingFailed") {
      const entry = state.networkById.get(String(params.requestId ?? ""))
      if (entry) {
        entry.failed = typeof params.errorText === "string" ? params.errorText : "failed"
      }
      return
    }
  }

  private pushConsole(
    state: TabState,
    entry: Omit<ConsoleEntry, "domain"> & { domain?: string },
  ): void {
    state.console.push({ ...entry, domain: entry.domain ?? state.domain })
    if (state.console.length > MAX_CONSOLE) state.console.shift()
  }
}
