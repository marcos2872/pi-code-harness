import { parseHTML } from "linkedom"

export interface DomState {
  window: any
  document: any
  focusLog: any[]
  scrollLog: any[]
  setHtml: (html: string) => void
  setTitle: (title: string) => void
  resetLogs: () => void
}

/**
 * Installs a linkedom DOM plus the browser polyfills the content scripts need.
 * Must be called before importing `src/content/a11y.ts` or `overlay.ts`.
 */
export function setupDom(initialHtml = "<html><head><title>Test</title></head><body></body></html>"): DomState {
  const { window, document } = parseHTML(initialHtml) as any
  const focusLog: any[] = []
  const scrollLog: any[] = []

  window.innerWidth = 1000
  window.innerHeight = 800
  try {
    window.top = window
  } catch {
    Object.defineProperty(window, "top", { value: window, configurable: true })
  }
  try {
    window.location = { href: "https://example.test/page", assign() {}, replace() {} }
  } catch {
    // ignore
  }

  const HTMLElementProto = window.HTMLElement.prototype
  HTMLElementProto.getBoundingClientRect = function () {
    const rect = this.__rect ?? { x: 0, y: 0, width: 100, height: 20 }
    const x = rect.x ?? 0
    const y = rect.y ?? 0
    const width = rect.width ?? 100
    const height = rect.height ?? 20
    return {
      x,
      y,
      width,
      height,
      top: y,
      left: x,
      right: x + width,
      bottom: y + height,
      toJSON() {
        return { x, y, width, height }
      },
    }
  }

  HTMLElementProto.checkVisibility = function () {
    let current: any = this
    for (let depth = 0; current && depth < 10; depth += 1) {
      if (current.hasAttribute?.("hidden")) return false
      const style = current.style ?? {}
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
        return false
      }
      current = current.parentElement
    }
    return true
  }

  window.getComputedStyle = (element: any) => ({
    display: element.style?.display || "block",
    visibility: element.style?.visibility || "visible",
    opacity: element.style?.opacity || "1",
  })

  HTMLElementProto.scrollIntoView = function (options: any) {
    this.__scroll = options
    scrollLog.push([this, options])
  }

  HTMLElementProto.focus = function (options?: any) {
    this.__focusedWith = options
    focusLog.push(this)
  }

  Object.defineProperty(window.HTMLInputElement.prototype, "setSelectionRange", {
    configurable: true,
    writable: true,
    value(start: number, end: number) {
      this.__selection = [start, end]
    },
  })
  Object.defineProperty(window.HTMLTextAreaElement.prototype, "setSelectionRange", {
    configurable: true,
    writable: true,
    value(start: number, end: number) {
      this.__selection = [start, end]
    },
  })

  Object.defineProperty(window.HTMLInputElement.prototype, "checked", {
    configurable: true,
    get() {
      return this.__checked !== undefined ? this.__checked : this.hasAttribute("checked")
    },
    set(value: boolean) {
      this.__checked = !!value
      if (value) this.setAttribute("checked", "")
      else this.removeAttribute("checked")
    },
  })
  Object.defineProperty(window.HTMLInputElement.prototype, "readOnly", {
    configurable: true,
    get() {
      return this.hasAttribute("readonly")
    },
  })
  Object.defineProperty(window.HTMLTextAreaElement.prototype, "readOnly", {
    configurable: true,
    get() {
      return this.hasAttribute("readonly")
    },
  })

  try {
    const valueDescriptor = Object.getOwnPropertyDescriptor(
      window.HTMLSelectElement.prototype,
      "value",
    )
    Object.defineProperty(window.HTMLSelectElement.prototype, "value", {
      configurable: true,
      get() {
        return valueDescriptor?.get ? valueDescriptor.get.call(this) : this.__value
      },
      set(next: unknown) {
        const target = String(next)
        const options = Array.from(this.options ?? []) as any[]
        for (const option of options) option.selected = false
        const match = options.find(
          (option) =>
            (option.getAttribute("value") ?? option.textContent?.trim() ?? "") === target,
        )
        if (match) match.selected = true
        this.__value = target
      },
    })
  } catch {
    // ignore
  }

  try {
    Object.defineProperty(window.HTMLSelectElement.prototype, "selectedOptions", {
      configurable: true,
      get() {
        const options = Array.from(this.options ?? []) as any[]
        const selected = options.filter((option) => option.selected)
        if (selected.length > 0) return selected
        const match = options.find((option) => option.value === this.value)
        return match ? [match] : options.slice(0, 1)
      },
    })
  } catch {
    // already present
  }

  try {
    Object.defineProperty(HTMLElementProto, "isContentEditable", {
      configurable: true,
      get() {
        const value = this.getAttribute?.("contenteditable")
        return value !== null && value !== undefined && value.toLowerCase() !== "false"
      },
    })
  } catch {
    // already present
  }

  try {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      writable: true,
      value: "visible",
    })
  } catch {
    // ignore
  }

  window.requestAnimationFrame = (callback: (time: number) => void) =>
    setTimeout(() => callback(Date.now()), 0)

  class MouseEvent extends window.Event {
    constructor(type: string, init: any = {}) {
      super(type, { bubbles: !!init.bubbles, cancelable: !!init.cancelable })
      this.clientX = init.clientX ?? 0
      this.clientY = init.clientY ?? 0
      this.view = init.view ?? null
      this.button = init.button ?? 0
      this.buttons = init.buttons ?? 0
    }
  }
  class PointerEvent extends MouseEvent {
    constructor(type: string, init: any = {}) {
      super(type, init)
      this.pointerId = init.pointerId ?? 1
      this.pointerType = init.pointerType ?? "mouse"
      this.isPrimary = init.isPrimary ?? true
    }
  }
  class DragEvent extends MouseEvent {
    constructor(type: string, init: any = {}) {
      super(type, init)
      this.dataTransfer = init.dataTransfer ?? null
    }
  }
  class DataTransfer {
    files: any[] = []
    items: any
    constructor() {
      const files = this.files
      this.items = {
        add: (file: any) => {
          files.push(file)
        },
      }
    }
  }

  window.MouseEvent = MouseEvent
  window.PointerEvent = PointerEvent
  window.DragEvent = DragEvent
  window.DataTransfer = DataTransfer
  window.CSS = {
    escape: (value: string) => String(value).replace(/([^a-zA-Z0-9_-])/g, "\\$1"),
  }

  Object.assign(globalThis as any, {
    window,
    document,
    Node: window.Node,
    HTMLElement: window.HTMLElement,
    HTMLInputElement: window.HTMLInputElement,
    HTMLTextAreaElement: window.HTMLTextAreaElement,
    HTMLSelectElement: window.HTMLSelectElement,
    HTMLButtonElement: window.HTMLButtonElement,
    Event: window.Event,
    InputEvent: window.InputEvent,
    MouseEvent,
    PointerEvent,
    DragEvent,
    DataTransfer,
    File: window.File,
    CSS: window.CSS,
    location: window.location,
  })

  return {
    window,
    document,
    focusLog,
    scrollLog,
    setHtml(html: string) {
      document.body.innerHTML = html
    },
    setTitle(title: string) {
      document.title = title
    },
    resetLogs() {
      focusLog.length = 0
      scrollLog.length = 0
    },
  }
}

export function setRect(element: any, rect: Partial<{ x: number; y: number; width: number; height: number }>) {
  element.__rect = { x: 0, y: 0, width: 100, height: 20, ...rect }
}
