export interface TreeOptions {
  filter?: "interactive" | "all"
  depth?: number
  refId?: string
  maxChars?: number
  includeHidden?: boolean
}

export interface A11yElement {
  ref: string
  role: string
  name: string
  tag: string
  type?: string
  value?: string
  checked?: boolean
  disabled?: boolean
  rect: { x: number; y: number; width: number; height: number }
  x?: number
  y?: number
}

export interface TreeResult {
  pageContent: string
  viewport: { width: number; height: number }
  count: number
  url: string
}

export interface FrameTree extends TreeResult {
  frameId: number
}

export interface UploadFile {
  data: string
  name: string
  mimeType?: string
}

const CONTENT_SCRIPT = "assets/content.js"
const FRAME_PREFIX = /^f(\d+)_(ref_\d+)$/
const BRIDGE_MISSING = "__piBridgeMissing"

export function parseRef(ref: string): { frameId: number; localRef: string } {
  const match = FRAME_PREFIX.exec(ref)
  if (match) return { frameId: Number(match[1]), localRef: match[2] }
  return { frameId: 0, localRef: ref }
}

export function isMainFrameRef(ref: string): boolean {
  return parseRef(ref).frameId === 0
}

export function frameTarget(tabId: number, frameId: number): chrome.scripting.InjectionTarget {
  return frameId === 0 ? { tabId, frameIds: [0] } : { tabId, frameIds: [frameId] }
}

export async function assertScriptable(tabId: number): Promise<void> {
  const tab = await chrome.tabs.get(tabId).catch(() => undefined)
  const url = tab?.url ?? ""
  if (!/^https?:\/\//i.test(url) && !/^file:\/\//i.test(url)) {
    throw new Error(
      `The tab is at "${url || "no URL"}". Use the navigate tool to open an http(s) page before reading or interacting with the content.`,
    )
  }
}

function pagePrepareError(): string {
  return "Could not prepare the page. Reload the tab and try again (chrome:// pages and the Chrome Web Store are blocked)."
}

function framePrepareError(frameId: number): string {
  return `Could not prepare frame ${frameId}.`
}

function isMissing(value: unknown): boolean {
  return Boolean(
    value &&
      typeof value === "object" &&
      (value as Record<string, unknown>)[BRIDGE_MISSING] === true,
  )
}

async function injectFrame(tabId: number, frameId: number): Promise<void> {
  await chrome.scripting.executeScript({
    target: frameTarget(tabId, frameId),
    files: [CONTENT_SCRIPT],
  })
}

async function runBridge<T>(
  tabId: number,
  frameId: number,
  fn: string,
  args: unknown[],
): Promise<{ value?: T; missing: boolean }> {
  const results = await chrome.scripting.executeScript({
    target: frameTarget(tabId, frameId),
    func: (name: string, params: unknown[]) => {
      const api = (window as unknown as { __piA11y?: Record<string, (...input: unknown[]) => unknown> })
        .__piA11y
      if (!api || typeof api[name] !== "function") return { __piBridgeMissing: true }
      return api[name](...params)
    },
    args: [fn, args],
  })
  const result = results[0]?.result
  if (isMissing(result)) return { missing: true }
  return { value: result as T | undefined, missing: false }
}

async function call<T>(
  tabId: number,
  frameId: number,
  fn: string,
  args: unknown[],
): Promise<T> {
  let outcome: { value?: T; missing: boolean } = { missing: false }
  try {
    outcome = await runBridge<T>(tabId, frameId, fn, args)
    if (outcome.missing) {
      await injectFrame(tabId, frameId)
      outcome = await runBridge<T>(tabId, frameId, fn, args)
      if (outcome.missing) {
        throw new Error(frameId === 0 ? pagePrepareError() : framePrepareError(frameId))
      }
    }
  } catch (error) {
    if (
      error instanceof Error &&
      /Cannot access|No frame|Frame with ID|No tab with id|Could not establish connection|Missing host permission/i.test(
        error.message,
      )
    ) {
      if (frameId === 0) {
        await assertScriptable(tabId)
        throw new Error(pagePrepareError(), { cause: error })
      }
      throw new Error(framePrepareError(frameId), { cause: error })
    }
    throw error
  }
  if (outcome.value === undefined) {
    throw new Error("The page returned no data.")
  }
  return outcome.value
}

export function generateTree(tabId: number, frameId: number, options: TreeOptions): Promise<TreeResult> {
  return call<TreeResult>(tabId, frameId, "generate", [options])
}

export function findElements(
  tabId: number,
  frameId: number,
  query: string,
  maxResults: number,
): Promise<A11yElement[]> {
  return call<A11yElement[]>(tabId, frameId, "find", [query, maxResults])
}

export async function resolveRef(tabId: number, ref: string): Promise<A11yElement | null> {
  const { frameId, localRef } = parseRef(ref)
  if (frameId !== 0) {
    throw new Error(
      `Ref ${ref} is inside an iframe and has no coordinates in the main frame. Use ref-based actions (click, form_input, type) instead of coordinates.`,
    )
  }
  return call<A11yElement | null>(tabId, 0, "resolve", [localRef])
}

export function setValue(tabId: number, ref: string, value: string): Promise<{ ok: boolean; error?: string }> {
  const { frameId, localRef } = parseRef(ref)
  return call<{ ok: boolean; error?: string }>(tabId, frameId, "setValue", [localRef, value])
}

export function clickRef(tabId: number, ref: string): Promise<{ ok: boolean; error?: string }> {
  const { frameId, localRef } = parseRef(ref)
  return call<{ ok: boolean; error?: string }>(tabId, frameId, "clickRef", [localRef])
}

export function hoverRef(tabId: number, ref: string): Promise<{ ok: boolean; error?: string }> {
  const { frameId, localRef } = parseRef(ref)
  return call<{ ok: boolean; error?: string }>(tabId, frameId, "hoverRef", [localRef])
}

export function scrollRef(tabId: number, ref: string): Promise<{ ok: boolean; error?: string }> {
  const { frameId, localRef } = parseRef(ref)
  return call<{ ok: boolean; error?: string }>(tabId, frameId, "scrollRef", [localRef])
}

export function focusRef(tabId: number, ref: string): Promise<{ ok: boolean; error?: string }> {
  const { frameId, localRef } = parseRef(ref)
  return call<{ ok: boolean; error?: string }>(tabId, frameId, "focusRef", [localRef])
}

export function uploadFiles(
  tabId: number,
  ref: string,
  files: UploadFile[],
): Promise<{ ok: boolean; target?: string; error?: string }> {
  const { frameId, localRef } = parseRef(ref)
  return call<{ ok: boolean; target?: string; error?: string }>(tabId, frameId, "uploadFiles", [localRef, files])
}

export function pageText(
  tabId: number,
  frameId: number,
  maxChars: number,
): Promise<{ text: string; title: string; url: string; source: string }> {
  return call<{ text: string; title: string; url: string; source: string }>(tabId, frameId, "pageText", [maxChars])
}

async function allFrames<T>(
  tabId: number,
  fn: string,
  args: unknown[],
): Promise<Array<{ frameId: number; result: T }>> {
  const invoke = () =>
    chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: (name: string, params: unknown[]) => {
        const api = (window as unknown as { __piA11y?: Record<string, (...input: unknown[]) => unknown> })
          .__piA11y
        if (!api || typeof api[name] !== "function") return { __piBridgeMissing: true }
        try {
          return api[name](...params)
        } catch {
          return undefined
        }
      },
      args: [fn, args],
    })
  let results: chrome.scripting.InjectionResult<unknown>[]
  try {
    results = await invoke()
    if (results.some((item) => isMissing(item.result))) {
      await chrome.scripting
        .executeScript({ target: { tabId, allFrames: true }, files: [CONTENT_SCRIPT] })
        .catch(() => undefined)
      results = await invoke()
    }
  } catch (error) {
    await assertScriptable(tabId)
    throw new Error(pagePrepareError(), { cause: error })
  }
  return results
    .filter((item) => item.result !== undefined && !isMissing(item.result))
    .map((item) => ({ frameId: item.frameId ?? 0, result: item.result as T }))
}

function prefixRefs(text: string, frameId: number): string {
  if (frameId === 0) return text
  return text.replace(/\[ref_(\d+)\]/g, `[f${frameId}_ref_$1]`)
}

export async function generateTreeFrames(
  tabId: number,
  options: TreeOptions,
): Promise<{ frames: FrameTree[]; combined: string; count: number }> {
  const results = await allFrames<TreeResult>(tabId, "generate", [options])
  const frames: FrameTree[] = results.map(({ frameId, result }) => ({
    frameId,
    ...result,
    pageContent: prefixRefs(result.pageContent, frameId),
  }))
  frames.sort((a, b) => a.frameId - b.frameId)
  const combined = frames
    .map((frame) =>
      frame.frameId === 0
        ? frame.pageContent
        : `[frame ${frame.frameId}: ${frame.url}]\n${frame.pageContent}`,
    )
    .join("\n\n")
  const count = frames.reduce((total, frame) => total + frame.count, 0)
  return { frames, combined, count }
}

export async function findElementsFrames(
  tabId: number,
  query: string,
  maxResults: number,
): Promise<A11yElement[]> {
  const results = await allFrames<A11yElement[]>(tabId, "find", [query, maxResults])
  const output: A11yElement[] = []
  for (const { frameId, result } of results) {
    if (!Array.isArray(result)) continue
    for (const element of result) {
      output.push({
        ...element,
        ref: frameId === 0 ? element.ref : `f${frameId}_${element.ref}`,
      })
    }
  }
  return output
}

export async function pageTextFrames(
  tabId: number,
  maxChars: number,
): Promise<{ text: string; title: string; url: string; source: string }> {
  const results = await allFrames<{ text: string; title: string; url: string; source: string }>(
    tabId,
    "pageText",
    [maxChars],
  )
  if (results.length === 0) throw new Error("The page has no readable text.")
  const mainEntry = results.find((item) => item.frameId === 0) ?? results[0]
  const main = mainEntry.result
  const extras = results
    .filter((item) => item !== mainEntry && item.result.text.trim())
    .map((item) => `[frame ${item.frameId}: ${item.result.url}]\n${item.result.text}`)
  const text = [main.text, ...extras].filter(Boolean).join("\n\n---\n\n")
  return { ...main, text }
}
