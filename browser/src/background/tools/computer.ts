import { clickRef, focusRef, hoverRef, isMainFrameRef, resolveRef, scrollRef } from "./a11y"
import { hideOverlay } from "../overlay"
import { withIndicator } from "./tabs"
import { waitForLoad } from "../wait"
import type { ToolContext, ToolMap, ToolResult } from "./types"
import { num, requireString, truncate } from "./types"
import { t } from "../../shared/i18n/runtime"

async function resolveTab(args: Record<string, unknown>, ctx: ToolContext): Promise<number> {
  const requested = typeof args.tabId === "number" ? args.tabId : undefined
  return (await ctx.tabs.resolveTab(ctx.sessionID, requested)).tabId
}

// Headers mostrados por `verbose: true` (o resto só com `includeHeaders`).
const HEADERS_PADRAO = [
  "authorization",
  "apikey",
  "content-type",
  "origin",
  "referer",
  "x-client-info",
  "accept-profile",
  "content-profile",
  "prefer",
  "location",
  "www-authenticate",
  "retry-after",
]

const MODIFIERS: Record<string, number> = {
  alt: 1,
  option: 1,
  ctrl: 2,
  control: 2,
  meta: 4,
  cmd: 4,
  command: 4,
  win: 4,
  shift: 8,
}

type KeyDetails = {
  key: string
  code: string
  windowsVirtualKeyCode?: number
  shift?: boolean
}

const NAMED_KEYS: Record<string, KeyDetails> = {
  enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 },
  tab: { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 },
  escape: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  esc: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  backspace: { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 },
  delete: { key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 },
  del: { key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 },
  home: { key: "Home", code: "Home", windowsVirtualKeyCode: 36 },
  end: { key: "End", code: "End", windowsVirtualKeyCode: 35 },
  pageup: { key: "PageUp", code: "PageUp", windowsVirtualKeyCode: 33 },
  pagedown: { key: "PageDown", code: "PageDown", windowsVirtualKeyCode: 34 },
  insert: { key: "Insert", code: "Insert", windowsVirtualKeyCode: 45 },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 },
  arrowup: { key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38 },
  arrowright: { key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 },
  arrowdown: { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 },
  space: { key: " ", code: "Space", windowsVirtualKeyCode: 32 },
}

function parseKey(input: string): { key: string; modifiers: number } {
  const raw = input.trim()
  if (raw === "+") return { key: "+", modifiers: 0 }
  const parts = raw.split("+")
  let modifiers = 0
  const keys: string[] = []
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index].trim()
    if (part === "" && index === parts.length - 1 && parts.length > 1) {
      keys.push("+")
      continue
    }
    if (!part) continue
    const value = MODIFIERS[part.toLowerCase()]
    if (value !== undefined) modifiers |= value
    else keys.push(part)
  }
  return { key: keys.at(-1) ?? raw, modifiers }
}

const PUNCTUATION: Record<string, { code: string; windowsVirtualKeyCode: number; shift?: boolean }> = {
  "!": { code: "Digit1", windowsVirtualKeyCode: 49, shift: true },
  "@": { code: "Digit2", windowsVirtualKeyCode: 50, shift: true },
  "#": { code: "Digit3", windowsVirtualKeyCode: 51, shift: true },
  "$": { code: "Digit4", windowsVirtualKeyCode: 52, shift: true },
  "%": { code: "Digit5", windowsVirtualKeyCode: 53, shift: true },
  "^": { code: "Digit6", windowsVirtualKeyCode: 54, shift: true },
  "&": { code: "Digit7", windowsVirtualKeyCode: 55, shift: true },
  "*": { code: "Digit8", windowsVirtualKeyCode: 56, shift: true },
  "(": { code: "Digit9", windowsVirtualKeyCode: 57, shift: true },
  ")": { code: "Digit0", windowsVirtualKeyCode: 48, shift: true },
  "-": { code: "Minus", windowsVirtualKeyCode: 189 },
  "_": { code: "Minus", windowsVirtualKeyCode: 189, shift: true },
  "=": { code: "Equal", windowsVirtualKeyCode: 187 },
  "+": { code: "Equal", windowsVirtualKeyCode: 187, shift: true },
  "[": { code: "BracketLeft", windowsVirtualKeyCode: 219 },
  "{": { code: "BracketLeft", windowsVirtualKeyCode: 219, shift: true },
  "]": { code: "BracketRight", windowsVirtualKeyCode: 221 },
  "}": { code: "BracketRight", windowsVirtualKeyCode: 221, shift: true },
  "\\": { code: "Backslash", windowsVirtualKeyCode: 220 },
  "|": { code: "Backslash", windowsVirtualKeyCode: 220, shift: true },
  ";": { code: "Semicolon", windowsVirtualKeyCode: 186 },
  ":": { code: "Semicolon", windowsVirtualKeyCode: 186, shift: true },
  "'": { code: "Quote", windowsVirtualKeyCode: 222 },
  "\"": { code: "Quote", windowsVirtualKeyCode: 222, shift: true },
  ",": { code: "Comma", windowsVirtualKeyCode: 188 },
  "<": { code: "Comma", windowsVirtualKeyCode: 188, shift: true },
  ".": { code: "Period", windowsVirtualKeyCode: 190 },
  ">": { code: "Period", windowsVirtualKeyCode: 190, shift: true },
  "/": { code: "Slash", windowsVirtualKeyCode: 191 },
  "?": { code: "Slash", windowsVirtualKeyCode: 191, shift: true },
  "`": { code: "Backquote", windowsVirtualKeyCode: 192 },
  "~": { code: "Backquote", windowsVirtualKeyCode: 192, shift: true },
}

function keyDetails(key: string, modifiers: number): KeyDetails {
  const letter = /^[a-z]$/i.test(key) ? key.toUpperCase() : undefined
  if (letter) {
    const shifted = (modifiers & MODIFIERS.shift) !== 0
    return {
      key: shifted ? letter : letter.toLowerCase(),
      code: `Key${letter}`,
      windowsVirtualKeyCode: letter.charCodeAt(0),
    }
  }

  if (/^[0-9]$/.test(key)) {
    if ((modifiers & MODIFIERS.shift) !== 0) {
      throw new Error(
        `Cannot infer the shifted character for ${key} without the keyboard layout. Pass the intended symbol directly (for example, "!") instead of "Shift+${key}".`,
      )
    }
    return { key, code: `Digit${key}`, windowsVirtualKeyCode: key.charCodeAt(0) }
  }

  const named = NAMED_KEYS[key.toLowerCase()]
  if (named) return named

  if (key.length === 1) {
    const punct = PUNCTUATION[key]
    if (punct) return { key, ...punct }
  }

  const functionKey = /^F([1-9]|1[0-2])$/i.exec(key)
  if (functionKey) {
    const normalized = `F${functionKey[1]}`
    return { key: normalized, code: normalized, windowsVirtualKeyCode: 111 + Number(functionKey[1]) }
  }

  // Símbolos são valores lógicos; sem o layout não inventamos um código físico.
  return { key, code: "" }
}

async function pointFor(
  args: Record<string, unknown>,
  ctx: ToolContext,
  tabId: number,
): Promise<{ x: number; y: number }> {
  const ref = typeof args.ref === "string" ? args.ref : undefined
  if (ref) {
    const element = await resolveRef(tabId, ref)
    if (!element) throw new Error(`Ref ${ref} is stale, hidden, or not found. Call read_page again.`)
    return { x: element.x ?? 0, y: element.y ?? 0 }
  }
  const coordinate = args.coordinate
  if (Array.isArray(coordinate) && coordinate.length >= 2) {
    const x = Number(coordinate[0])
    const y = Number(coordinate[1])
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error("Invalid coordinate.")
    return { x, y }
  }
  throw new Error("Provide `ref` or `coordinate`.")
}

async function adoptOpenerTabs(ctx: ToolContext, tabId: number): Promise<number[]> {
  const tab = await chrome.tabs.get(tabId).catch(() => undefined)
  if (!tab?.windowId) return []
  if (tab.status === "loading") {
    await waitForLoad(tabId).catch(() => undefined)
  }
  const groupId = await ctx.tabs.groupOf(ctx.sessionID)
  if (groupId === null) return []
  const tabs = await chrome.tabs.query({ windowId: tab.windowId })
  const adopted: number[] = []
  for (const candidate of tabs) {
    if (candidate.id === undefined || candidate.groupId === groupId) continue
    if (candidate.openerTabId !== tabId) continue
    await ctx.tabs.addTab(ctx.sessionID, candidate.id)
    adopted.push(candidate.id)
  }
  return adopted
}

export const computerTools: ToolMap = {
  async computer(args, ctx): Promise<ToolResult> {
    const tabId = await resolveTab(args, ctx)
    const action = requireString(args, "action")
    const tab = await chrome.tabs.get(tabId).catch(() => undefined)

    if (action === "wait") {
      const seconds = Math.min(Math.max(num(args.duration) ?? 1, 0.1), 10)
      await withIndicator(ctx, tabId, `Waiting ${seconds}s`, () => sleep(seconds * 1000, ctx.signal))
      return { content: `Waited ${seconds}s.` }
    }

    if (action === "screenshot") {
      const allowed = await ctx.ask({
        kind: "action",
        tool: "computer",
        title: t("permission.ask.screenshot"),
        detail: tab?.title,
        url: tab?.url,
      })
      if (!allowed) return { content: "Screenshot denied by the user." }
      return withIndicator(ctx, tabId, "Capturando screenshot", async () => {
        await hideOverlay(tabId)
        const data = await ctx.cdp.screenshot(tabId)
        return {
          content: `Screenshot captured (${tab?.title ?? "page"}).`,
          images: [{ name: `screenshot-${Date.now()}.png`, mime: "image/png", data }],
        }
      })
    }

    if (action === "zoom") {
      const allowed = await ctx.ask({
        kind: "action",
        tool: "computer",
        title: t("permission.ask.zoom"),
        detail: tab?.title,
        url: tab?.url,
      })
      if (!allowed) return { content: "Capture denied by the user." }
      const region = args.region
      let clip: { x: number; y: number; width: number; height: number; scale: number } | undefined
      if (Array.isArray(region) && region.length >= 4) {
        const coords = region.slice(0, 4).map(Number)
        if (coords.every((value) => Number.isFinite(value))) {
          const [x1, y1, x2, y2] = coords
          clip = {
            x: Math.max(0, Math.min(x1, x2)),
            y: Math.max(0, Math.min(y1, y2)),
            width: Math.max(1, Math.abs(x2 - x1)),
            height: Math.max(1, Math.abs(y2 - y1)),
            scale: 2,
          }
        }
      }
      return withIndicator(ctx, tabId, t("activity.capturingRegion"), async () => {
        await hideOverlay(tabId)
        const data = await ctx.cdp.screenshot(tabId, clip ? { clip } : {})
        return {
          content: "Region captured.",
          images: [{ name: `zoom-${Date.now()}.png`, mime: "image/png", data }],
        }
      })
    }

    const allowed = await ctx.ask({
      kind: "action",
      tool: "computer",
      title: actionTitle(action),
      detail: actionDetail(args),
      url: tab?.url,
      text: typeof args.text === "string" ? args.text.slice(0, 2000) : undefined,
    })
    if (!allowed) return { content: "Action denied by the user." }

    if (action === "click") {
      const ref = typeof args.ref === "string" ? args.ref : undefined
      if (ref && !isMainFrameRef(ref)) {
        const result = await withIndicator(ctx, tabId, t("activity.clickingShort"), () => clickRef(tabId, ref))
        if (!result.ok) throw new Error(result.error ?? "Failed to click the element.")
        await sleep(120, ctx.signal)
        const adopted = await adoptOpenerTabs(ctx, tabId)
        const suffix =
          adopted.length > 0
            ? `\nThe new tab opened as Tab ID ${adopted.join(", ")} and joined this session's group.`
            : ""
        return { content: `Clicked ${ref} (iframe, via DOM events).${suffix}` }
      }
      const point = await pointFor(args, ctx, tabId)
      const button = args.button === "right" ? "right" : args.button === "middle" ? "middle" : "left"
      const count = Math.min(Math.max(num(args.click_count) ?? num(args.clickCount) ?? 1, 1), 3)
      await ctx.indicator(tabId, t("activity.clickingShort"), true)
      await ctx.cursor(tabId, point.x, point.y, { click: true })
      try {
        await ctx.cdp.mouse(tabId, "mouseMoved", point.x, point.y)
        for (let index = 1; index <= count; index += 1) {
          await ctx.cdp.mouse(tabId, "mousePressed", point.x, point.y, { button, clickCount: index })
          await ctx.cdp.mouse(tabId, "mouseReleased", point.x, point.y, { button, clickCount: index })
        }
      } catch (error) {
        if (!ref) {
          await ctx.hideIndicator(tabId)
          throw error
        }
        const fallback = await clickRef(tabId, ref)
        if (!fallback.ok) {
          await ctx.hideIndicator(tabId)
          throw new Error(fallback.error ?? "Failed to click (DevTools open?).", { cause: error })
        }
      }
      await sleep(150, ctx.signal)
      const adopted = await adoptOpenerTabs(ctx, tabId)
      await ctx.hideIndicator(tabId)
      const suffix =
        adopted.length > 0
          ? `\nThe new tab opened as Tab ID ${adopted.join(", ")} and joined this session's group.`
          : ""
      return { content: `Clicked (${Math.round(point.x)}, ${Math.round(point.y)}).${suffix}` }
    }

    if (action === "hover") {
      return withIndicator(ctx, tabId, t("activity.hoveringShort"), async () => {
        const ref = typeof args.ref === "string" ? args.ref : undefined
        if (ref && !isMainFrameRef(ref)) {
          const result = await hoverRef(tabId, ref)
          if (!result.ok) throw new Error(result.error ?? "Falha no hover.")
          return { content: `Hovered at ${ref} (iframe, via DOM events).` }
        }
        const point = await pointFor(args, ctx, tabId)
        await ctx.cursor(tabId, point.x, point.y)
        try {
          await ctx.cdp.mouse(tabId, "mouseMoved", point.x, point.y)
        } catch (error) {
          if (!ref) throw error
          const fallback = await hoverRef(tabId, ref)
          if (!fallback.ok) throw new Error(fallback.error ?? "Falha no hover (DevTools aberto?).", { cause: error })
        }
        return { content: `Hovered at (${Math.round(point.x)}, ${Math.round(point.y)}).` }
      })
    }

    if (action === "type") {
      const text = typeof args.text === "string" ? args.text : ""
      if (!text) throw new Error("Informe `text`.")
      await ctx.indicator(tabId, "Digitando", true)
      try {
        if (typeof args.ref === "string") {
          const result = await focusRef(tabId, args.ref)
          if (!result.ok) throw new Error(result.error ?? "Failed to focus the field.")
          await sleep(60, ctx.signal)
        }
        await ctx.cdp.text(tabId, text)
        if (args.submit === true) {
          await ctx.cdp.key(tabId, "keyDown", "Enter", { code: "Enter", windowsVirtualKeyCode: 13 })
          await ctx.cdp.key(tabId, "keyUp", "Enter", { code: "Enter", windowsVirtualKeyCode: 13 })
        }
        await sleep(100, ctx.signal)
        await adoptOpenerTabs(ctx, tabId)
      } finally {
        await ctx.hideIndicator(tabId)
      }
      return { content: `Typed ${text.length} character(s)${args.submit === true ? " and pressed Enter" : ""}.` }
    }

    if (action === "key") {
      const raw = requireString(args, "keys")
      const { key, modifiers } = parseKey(raw)
      const details = keyDetails(key, modifiers)
      const mods = details.shift ? modifiers | MODIFIERS.shift : modifiers
      const printable = key.length === 1 && (mods & (MODIFIERS.ctrl | MODIFIERS.meta | MODIFIERS.alt)) === 0
      const options = {
        code: details.code,
        windowsVirtualKeyCode: details.windowsVirtualKeyCode,
        modifiers: mods,
        text: printable ? details.key : undefined,
      }
      await ctx.cdp.key(tabId, "keyDown", details.key, options)
      await ctx.cdp.key(tabId, "keyUp", details.key, { ...options, text: undefined })
      await sleep(80, ctx.signal)
      await adoptOpenerTabs(ctx, tabId)
      return { content: `Pressed key ${raw}.` }
    }

    if (action === "scroll") {
      const direction = typeof args.scroll_direction === "string" ? args.scroll_direction : "down"
      if (!["up", "down", "left", "right"].includes(direction)) {
        throw new Error(`Invalid scroll direction: ${direction}. Use up, down, left or right.`)
      }
      const amount = Math.min(Math.max(num(args.scroll_amount) ?? 600, 50), 5000)
      const ref = typeof args.ref === "string" ? args.ref : undefined
      if (ref && !isMainFrameRef(ref)) {
        const result = await withIndicator(ctx, tabId, t("activity.scrollingShort"), () => scrollRef(tabId, ref))
        if (!result.ok) throw new Error(result.error ?? "Failed to scroll to the element.")
        return { content: `Scrolled to ${ref} (iframe).` }
      }
      const point =
        typeof args.ref === "string" || Array.isArray(args.coordinate)
          ? await pointFor(args, ctx, tabId)
          : await center(tabId)
      const deltaX = direction === "left" ? -amount : direction === "right" ? amount : 0
      const deltaY = direction === "up" ? -amount : direction === "down" ? amount : 0
      await ctx.indicator(tabId, "Rolando", true)
      await ctx.cursor(tabId, point.x, point.y)
      try {
        await ctx.cdp.wheel(tabId, point.x, point.y, deltaX, deltaY)
        await sleep(150, ctx.signal)
      } finally {
        await ctx.hideIndicator(tabId)
      }
      return { content: `Scrolled ${direction} by ${amount}px.` }
    }

    throw new Error(`Unknown action: ${action}`)
  },

  async javascript_tool(args, ctx): Promise<ToolResult> {
    const tabId = await resolveTab(args, ctx)
    const code = requireString(args, "text")
    const tab = await chrome.tabs.get(tabId).catch(() => undefined)
    const allowed = await ctx.ask({
      kind: "action",
      tool: "javascript_tool",
      title: t("permission.ask.javascript"),
      detail: tab?.title,
      url: tab?.url,
      text: code.slice(0, 2000),
    })
    if (!allowed) return { content: "Execution denied by the user." }
    return withIndicator(ctx, tabId, t("activity.runningJs"), async () => {
      const result = await ctx.cdp.evaluate(tabId, code, { awaitPromise: true, timeoutMs: 10_000 })
      if (result.exception) {
        return { content: `Execution error: ${truncate(result.exception, 5000)}` }
      }
      const value = result.value
      const text =
        value === undefined
          ? "undefined"
          : typeof value === "string"
            ? value
            : (JSON.stringify(value, null, 2) ?? String(value))
      return { content: truncate(text), metadata: { tabId } }
    })
  },

  async read_console_messages(args, ctx): Promise<ToolResult> {
    const tabId = await resolveTab(args, ctx)
    await ctx.cdp.enableRuntime(tabId)
    const pattern = typeof args.pattern === "string" ? args.pattern : undefined
    const onlyErrors = args.onlyErrors === true || args.only_errors === true
    const limit = Math.min(Math.max(num(args.limit) ?? 100, 1), 500)
    const clear = args.clear === true
    const entries = ctx.cdp
      .consoleMessages(tabId)
      .filter((entry) => !onlyErrors || entry.type === "error" || entry.type === "exception")
      .filter((entry) => !pattern || entry.text.toLowerCase().includes(pattern.toLowerCase()))
    if (clear) ctx.cdp.clearConsole(tabId)
    if (entries.length === 0) {
      return {
        content:
          "No console messages found.\n\nMonitoring starts when this tool is used; reload the page to capture loading messages.",
      }
    }
    const slice = entries.slice(-limit)
    const lines = slice.map((entry, index) => {
      const where = entry.url && entry.lineNumber !== undefined ? ` (${entry.url}:${entry.lineNumber})` : ""
      return `[${index + 1}] [${entry.type.toUpperCase()}]${where}\n${entry.text}`
    })
    return { content: `Found ${entries.length} message(s)${entries.length > limit ? ` (showing ${limit})` : ""}:\n\n${lines.join("\n\n")}` }
  },

  async read_network_requests(args, ctx): Promise<ToolResult> {
    const tabId = await resolveTab(args, ctx)
    await ctx.cdp.enableNetwork(tabId)
    const pattern = typeof args.urlPattern === "string" ? args.urlPattern : typeof args.url_pattern === "string" ? args.url_pattern : undefined
    const limit = Math.min(Math.max(num(args.limit) ?? 100, 1), 500)
    const clear = args.clear === true
    const extras = Array.isArray(args.includeHeaders) ? args.includeHeaders.filter((h): h is string => typeof h === "string") : []
    const verbose = args.verbose === true || extras.length > 0
    const entries = ctx.cdp
      .networkRequests(tabId)
      .filter((entry) => !pattern || entry.url.toLowerCase().includes(pattern.toLowerCase()))
    if (clear) ctx.cdp.clearNetwork(tabId)
    if (entries.length === 0) {
      return {
        content:
          "No requests found.\n\nMonitoring starts when this tool is used; reload the page to capture the initial requests.",
      }
    }
    const mostrados = verbose
      ? new Set([...HEADERS_PADRAO, ...extras.map((h) => h.toLowerCase())])
      : undefined
    const slice = entries.slice(-limit)
    const lines = slice.map((entry, index) => {
      const status = entry.status ?? (entry.failed ? `failed (${entry.failed})` : "pending")
      const cabecalho = `${index + 1}. url: ${entry.url}\n   method: ${entry.method}\n   statusCode: ${status}`
      if (!mostrados) return cabecalho
      const filtrados = (headers?: Record<string, string>) =>
        headers
          ? Object.entries(headers).filter(([chave]) => mostrados.has(chave))
          : []
      const req = filtrados(entry.requestHeaders).map(([c, v]) => `\n   req.${c}: ${v}`)
      const res = filtrados(entry.responseHeaders).map(([c, v]) => `\n   res.${c}: ${v}`)
      return cabecalho + req.join("") + res.join("")
    })
    return { content: `Found ${entries.length} request(s)${entries.length > limit ? ` (showing ${limit})` : ""}:\n\n${lines.join("\n\n")}` }
  },
}

function actionTitle(action: string): string {
  switch (action) {
    case "click":
      return t("permission.ask.click")
    case "type":
      return t("permission.ask.type")
    case "key":
      return t("permission.ask.key")
    case "scroll":
      return t("permission.ask.scroll")
    case "hover":
      return t("permission.ask.hover")
    default:
      return t("permission.ask.action", { action })
  }
}

function actionDetail(args: Record<string, unknown>): string | undefined {
  if (typeof args.ref === "string") return `Element ${args.ref}`
  if (Array.isArray(args.coordinate)) {
    const [x, y] = args.coordinate
    return t("permission.ask.coordinate", { x: Number(x), y: Number(y) })
  }
  if (typeof args.keys === "string") return args.keys
  return undefined
}

async function center(tabId: number): Promise<{ x: number; y: number }> {
  const [result] = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [0] },
    func: () => ({ x: Math.round(window.innerWidth / 2), y: Math.round(window.innerHeight / 2) }),
  })
  return (result?.result as { x: number; y: number } | undefined) ?? { x: 400, y: 300 }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Execution interrupted by the user."))
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(new Error("Execution interrupted by the user."))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}
