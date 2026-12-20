interface ElementInfo {
  ref: string
  role: string
  name: string
  tag: string
  type?: string
  value?: string
  checked?: boolean
  disabled?: boolean
  rect: { x: number; y: number; width: number; height: number }
}

interface TreeOptions {
  filter?: "interactive" | "all"
  depth?: number
  refId?: string
  maxChars?: number
  includeHidden?: boolean
}

interface TreeResult {
  pageContent: string
  viewport: { width: number; height: number }
  count: number
  url: string
}

const ROLE_BY_TAG: Record<string, string> = {
  a: "link",
  button: "button",
  select: "combobox",
  textarea: "textbox",
  h1: "heading",
  h2: "heading",
  h3: "heading",
  h4: "heading",
  h5: "heading",
  h6: "heading",
  img: "image",
  nav: "navigation",
  main: "main",
  header: "banner",
  footer: "contentinfo",
  section: "region",
  article: "article",
  aside: "complementary",
  form: "form",
  table: "table",
  ul: "list",
  ol: "list",
  li: "listitem",
  label: "label",
  dialog: "dialog",
}

const INTERACTIVE_ROLES = new Set([
  "link",
  "button",
  "textbox",
  "checkbox",
  "radio",
  "combobox",
  "listbox",
  "menuitem",
  "tab",
  "switch",
  "slider",
  "searchbox",
  "spinbutton",
])

const FIND_ROLES = new Set([
  ...INTERACTIVE_ROLES,
  "heading",
  "label",
  "image",
  "option",
  "menuitemcheckbox",
  "menuitemradio",
  "treeitem",
  "gridcell",
  "cell",
  "dialog",
])

const TEXT_ROLES = new Set([
  ...INTERACTIVE_ROLES,
  "heading",
  "label",
  "image",
  "option",
  "menuitemcheckbox",
  "menuitemradio",
  "treeitem",
  "cell",
  "dialog",
])

const TEXT_TAGS = new Set([
  "p",
  "span",
  "strong",
  "em",
  "b",
  "i",
  "u",
  "s",
  "small",
  "mark",
  "time",
  "code",
  "pre",
  "blockquote",
  "figcaption",
  "dt",
  "dd",
  "li",
  "td",
  "th",
  "address",
  "cite",
  "q",
  "abbr",
  "kbd",
  "samp",
  "var",
  "sub",
  "sup",
  "button",
  "a",
  "label",
  "option",
  "summary",
  "legend",
  "caption",
])

const SKIP_TAGS = new Set(["script", "style", "noscript", "meta", "link", "head", "template"])

function roleOf(element: Element): string {
  const explicit = element.getAttribute("role")
  if (explicit) return explicit
  const tag = element.tagName.toLowerCase()
  if (tag === "input") {
    const type = (element.getAttribute("type") ?? "text").toLowerCase()
    if (type === "hidden") return "generic"
    if (type === "submit" || type === "button" || type === "reset" || type === "file") return "button"
    if (type === "checkbox") return "checkbox"
    if (type === "radio") return "radio"
    if (type === "search") return "searchbox"
    if (type === "range") return "slider"
    return "textbox"
  }
  return ROLE_BY_TAG[tag] ?? "generic"
}

function isSensitive(element: Element): boolean {
  const tag = element.tagName.toLowerCase()
  if (tag === "input") {
    const type = (element.getAttribute("type") ?? "").toLowerCase()
    if (type === "password" || type === "hidden") return true
  }
  const autocomplete = (element.getAttribute("autocomplete") ?? "").toLowerCase()
  return [
    "current-password",
    "new-password",
    "one-time-code",
    "cc-number",
    "cc-csc",
    "cc-exp",
    "cc-exp-month",
    "cc-exp-year",
  ].some((token) => autocomplete.includes(token))
}

function textOf(element: Element): string {
  return (element.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 160)
}

function directText(element: Element): string {
  let text = ""
  for (const node of Array.from(element.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) text += node.textContent ?? ""
  }
  return text.replace(/\s+/g, " ").trim().slice(0, 160)
}

function labelFor(element: Element): string {
  const labels = (element as HTMLInputElement).labels
  if (labels && labels.length > 0) {
    const text = textOf(labels[0])
    if (text) return text
  }
  const closest = element.closest("label")
  if (closest) {
    const text = textOf(closest)
    if (text) return text
  }
  const id = element.getAttribute("id")
  if (!id) return ""
  try {
    const label = document.querySelector(`label[for="${CSS.escape(id)}"]`)
    return label ? textOf(label) : ""
  } catch {
    return ""
  }
}

function accessibleName(element: Element, role: string): string {
  const aria = element.getAttribute("aria-label")
  if (aria?.trim()) return aria.trim().slice(0, 160)
  const labelledBy = element.getAttribute("aria-labelledby")
  if (labelledBy) {
    const text = labelledBy
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" ")
      .replace(/\s+/g, " ")
      .trim()
    if (text) return text.slice(0, 160)
  }
  const tag = element.tagName.toLowerCase()
  if (tag === "img") return (element.getAttribute("alt") ?? "").slice(0, 160)
  if (tag === "input" || tag === "textarea" || tag === "select") {
    const type = (element.getAttribute("type") ?? "text").toLowerCase()
    if (isSensitive(element)) {
      const hint =
        labelFor(element) ||
        element.getAttribute("placeholder") ||
        element.getAttribute("title") ||
        ""
      return hint ? `${hint} [value redacted]` : "[value redacted]"
    }
    const label = labelFor(element)
    if (label) return label.slice(0, 160)
    const placeholder = element.getAttribute("placeholder")
    if (placeholder?.trim()) return placeholder.trim().slice(0, 160)
    if (tag === "select") {
      const select = element as HTMLSelectElement
      return (select.selectedOptions[0]?.textContent ?? "").trim().slice(0, 160)
    }
    if (tag === "input") {
      const input = element as HTMLInputElement
      if (type === "file") {
        return (element.getAttribute("title")?.trim() || "file").slice(0, 160)
      }
      if (type === "submit" || type === "button" || type === "reset") {
        if (input.value) return input.value.slice(0, 160)
        if (type === "submit") return "Submit"
        if (type === "reset") return "Reset"
      }
      if (type === "checkbox" || type === "radio") {
        const title = element.getAttribute("title")
        if (title?.trim()) return title.trim().slice(0, 160)
        if (input.value && input.value !== "on") return input.value.slice(0, 80)
        return ""
      }
      if (input.value) return String(input.value).slice(0, 80)
    }
    if (tag === "textarea") {
      const value = (element as HTMLTextAreaElement).value
      if (value) return String(value).slice(0, 80)
    }
  }
  const title = element.getAttribute("title")
  if (title?.trim()) return title.trim().slice(0, 160)
  if (TEXT_ROLES.has(role) || TEXT_TAGS.has(tag)) {
    const text = textOf(element)
    if (text) return text
  }
  if (element.children.length === 0) {
    const text = textOf(element)
    if (text) return text
  } else {
    const direct = directText(element)
    if (direct) return direct
  }
  return ""
}

function styleVisible(element: Element): boolean {
  const check = (element as HTMLElement).checkVisibility
  if (typeof check === "function") {
    return check.call(element, { checkOpacity: true, checkVisibilityCSS: true })
  }
  let current: Element | null = element
  for (let depth = 0; current && depth < 10; depth += 1) {
    const style = window.getComputedStyle(current)
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false
    current = current.parentElement
  }
  return true
}

function visibleRect(element: Element): DOMRect | null {
  if (!styleVisible(element)) return null
  const rect = element.getBoundingClientRect()
  return rect.width > 0 || rect.height > 0 || element.children.length > 0 ? rect : null
}

function isInteractive(element: Element, role: string): boolean {
  if (INTERACTIVE_ROLES.has(role)) return true
  if (element.hasAttribute("onclick")) return true
  if (element.hasAttribute("contenteditable")) return true
  const tabindex = element.getAttribute("tabindex")
  return tabindex !== null && Number(tabindex) >= 0
}

function install(): void {
  const existing = (window as unknown as { __piA11y?: unknown }).__piA11y
  if (existing) return

  const elementToRef = new WeakMap<Element, string>()
  const refToElement = new Map<string, Element>()
  let counter = 0

  function refOf(element: Element): string {
    let ref = elementToRef.get(element)
    if (!ref) {
      counter += 1
      ref = `ref_${counter}`
      elementToRef.set(element, ref)
      refToElement.set(ref, element)
    }
    return ref
  }

  function pruneRefs(): void {
    if (refToElement.size < 5000) return
    for (const [ref, element] of refToElement) {
      if (!element.isConnected) refToElement.delete(ref)
    }
  }

  function liveElement(ref: string): Element | null {
    const element = refToElement.get(ref)
    if (!element || !element.isConnected) return null
    return element
  }

  function staleError(ref: string): string {
    return `Ref ${ref} is stale or not found. Call read_page again.`
  }

  function describe(element: Element, rect?: DOMRect): ElementInfo {
    const role = roleOf(element)
    const tag = element.tagName.toLowerCase()
    const box = rect ?? element.getBoundingClientRect()
    const info: ElementInfo = {
      ref: refOf(element),
      role,
      name: accessibleName(element, role),
      tag,
      rect: {
        x: Math.round(box.x),
        y: Math.round(box.y),
        width: Math.round(box.width),
        height: Math.round(box.height),
      },
    }
    const type = element.getAttribute("type")
    if (type) info.type = type
    if (element instanceof HTMLInputElement) {
      const kind = (type ?? "text").toLowerCase()
      if (kind === "checkbox" || kind === "radio") info.checked = element.checked
      if (
        !isSensitive(element) &&
        element.value &&
        kind !== "checkbox" &&
        kind !== "radio" &&
        kind !== "file" &&
        kind !== "button" &&
        kind !== "submit" &&
        kind !== "reset"
      ) {
        info.value = element.value.slice(0, 120)
      }
      info.disabled = element.disabled
    }
    if (element instanceof HTMLTextAreaElement) {
      if (element.value) info.value = element.value.slice(0, 120)
      info.disabled = element.disabled
    }
    if (element instanceof HTMLSelectElement) {
      info.value = element.selectedOptions[0]?.textContent?.trim().slice(0, 80)
      info.disabled = element.disabled
    }
    if (element instanceof HTMLButtonElement) {
      info.disabled = element.disabled
    }
    if ((element as HTMLElement).isContentEditable) info.role = "textbox"
    return info
  }

  function walk(
    node: Element,
    depth: number,
    maxDepth: number,
    filter: "interactive" | "all",
    includeHidden: boolean,
    lines: string[],
    collected: ElementInfo[],
  ): void {
    if (depth > maxDepth) return
    const tag = node.tagName.toLowerCase()
    if (SKIP_TAGS.has(tag)) return
    if (tag === "input" && (node.getAttribute("type") ?? "").toLowerCase() === "hidden") return
    const rect = includeHidden ? node.getBoundingClientRect() : visibleRect(node)
    if (rect === null) return
    const role = roleOf(node)
    const interactive = isInteractive(node, role)
    if (filter === "all" || interactive) {
      const info = describe(node, rect)
      collected.push(info)
      const indent = "  ".repeat(Math.min(depth, 12))
      const bits = [`${indent}[${info.ref}] ${info.role}`]
      if (info.name) bits.push(`"${info.name.replace(/"/g, '\\"')}"`)
      if (info.value) bits.push(`= ${JSON.stringify(info.value)}`)
      if (info.checked !== undefined) bits.push(`(${info.checked ? "checked" : "unchecked"})`)
      if (info.disabled) bits.push("(disabled)")
      lines.push(bits.join(" "))
    }
    for (const child of Array.from(node.children)) {
      walk(child, depth + 1, maxDepth, filter, includeHidden, lines, collected)
    }
  }

  function viewport() {
    return { width: window.innerWidth, height: window.innerHeight }
  }

  function generate(options: TreeOptions = {}): TreeResult {
    const filter = options.filter === "interactive" ? "interactive" : "all"
    const maxDepth = Math.max(1, Math.min(options.depth ?? 12, 30))
    const includeHidden = options.includeHidden ?? false
    const lines: string[] = []
    const collected: ElementInfo[] = []
    let root: Element | null = document.body ?? document.documentElement
    if (options.refId) {
      const element = liveElement(options.refId)
      if (!element) {
        return {
          pageContent: `Ref ${options.refId} is stale or not found. Call read_page again.`,
          viewport: viewport(),
          count: 0,
          url: location.href,
        }
      }
      root = element
    }
    if (root) walk(root, 0, maxDepth, filter, includeHidden, lines, collected)
    const maxChars = Math.max(1000, options.maxChars ?? 50_000)
    const joined = lines.join("\n")
    let text = joined
    if (text.length > maxChars) {
      const cut = text.lastIndexOf("\n", maxChars)
      text = text.slice(0, cut > 0 ? cut : maxChars)
      text += `\n\n[truncated at ${maxChars} of ${joined.length} characters]`
    }
    pruneRefs()
    return { pageContent: text, viewport: viewport(), count: collected.length, url: location.href }
  }

  function find(query: string, maxResults = 20): ElementInfo[] {
    const clean = query.trim()
    if (!clean) return []
    const queryLower = clean.toLowerCase()
    const tokens = queryLower.split(/\s+/).filter(Boolean)
    const max = Math.max(1, Math.min(Math.trunc(maxResults) || 20, 50))
    const root = document.body ?? document.documentElement
    if (!root) return []
    const matches: Array<{ element: Element; score: number; allTokens: boolean }> = []
    let visited = 0
    const visit = (node: Element, depth: number): void => {
      if (depth > 30 || visited >= 20_000) return
      visited += 1
      const tag = node.tagName.toLowerCase()
      if (SKIP_TAGS.has(tag)) return
      if (tag === "input" && (node.getAttribute("type") ?? "").toLowerCase() === "hidden") return
      if (!styleVisible(node)) return
      const role = roleOf(node)
      const interactive = isInteractive(node, role)
      if (FIND_ROLES.has(role) || interactive) {
        const name = accessibleName(node, role)
        const type = (node.getAttribute("type") ?? "").toLowerCase()
        const nameLower = name.toLowerCase()
        const haystack = `${role} ${nameLower} ${tag} ${type}`
        let score = 0
        if (nameLower && nameLower === queryLower) score += 10
        else if (nameLower && nameLower.includes(queryLower)) score += 6
        if (role.toLowerCase() === queryLower) score += 5
        for (const token of tokens) {
          if (nameLower.includes(token)) score += 2
          else if (haystack.includes(token)) score += 1
        }
        if (score > 0 && interactive) score += 1
        const allTokens = tokens.every((token) => haystack.includes(token))
        if (allTokens) score += 4
        if (score > 0) matches.push({ element: node, score, allTokens })
      }
      for (const child of Array.from(node.children)) visit(child, depth + 1)
    }
    visit(root, 0)
    matches.sort((a, b) => b.score - a.score)
    const preferred = tokens.length > 1 && matches.some((item) => item.allTokens)
      ? matches.filter((item) => item.allTokens)
      : matches
    const output = preferred.slice(0, max).map(({ element }) => describe(element))
    pruneRefs()
    return output
  }

  function resolve(ref: string): (ElementInfo & { x: number; y: number }) | null {
    const element = liveElement(ref)
    if (!element) return null
    element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" as ScrollBehavior })
    const rect = element.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    return {
      ...describe(element, rect),
      x: Math.round(rect.x + rect.width / 2),
      y: Math.round(rect.y + rect.height / 2),
    }
  }

  function parseBoolean(value: string): boolean | null {
    const lower = value.trim().toLowerCase()
    if (["true", "1", "checked", "yes", "on"].includes(lower)) return true
    if (["false", "0", "unchecked", "no", "off", ""].includes(lower)) return false
    return null
  }

  function setValue(ref: string, value: string): { ok: boolean; error?: string } {
    const element = liveElement(ref)
    if (!element) return { ok: false, error: staleError(ref) }
    const tag = element.tagName.toLowerCase()
    if (element instanceof HTMLInputElement) {
      if (element.disabled || element.readOnly) {
        return { ok: false, error: "Field is disabled or read-only." }
      }
      if (element.type === "file") {
        return { ok: false, error: "Use upload_image to set file inputs." }
      }
      if (element.type === "checkbox" || element.type === "radio") {
        const desired = parseBoolean(value)
        if (desired === null) {
          return { ok: false, error: `Invalid boolean value for ${element.type}: ${value}` }
        }
        if (element.checked !== desired) {
          if (element.type === "radio") {
            element.checked = desired
            element.dispatchEvent(new Event("input", { bubbles: true }))
            element.dispatchEvent(new Event("change", { bubbles: true }))
          } else {
            element.click()
          }
        }
        return { ok: true }
      }
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
      element.focus()
      setter?.call(element, value)
      element.dispatchEvent(new Event("input", { bubbles: true }))
      element.dispatchEvent(new Event("change", { bubbles: true }))
      return { ok: true }
    }
    if (element instanceof HTMLTextAreaElement) {
      if (element.disabled || element.readOnly) {
        return { ok: false, error: "Field is disabled or read-only." }
      }
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set
      element.focus()
      setter?.call(element, value)
      element.dispatchEvent(new Event("input", { bubbles: true }))
      element.dispatchEvent(new Event("change", { bubbles: true }))
      return { ok: true }
    }
    if (element instanceof HTMLSelectElement) {
      if (element.disabled) return { ok: false, error: "Field is disabled or read-only." }
      const option = Array.from(element.options).find(
        (item) => item.value === value || item.textContent?.trim() === value,
      )
      if (!option) return { ok: false, error: "Option not found in the select." }
      element.value = option.value
      element.dispatchEvent(new Event("input", { bubbles: true }))
      element.dispatchEvent(new Event("change", { bubbles: true }))
      return { ok: true }
    }
    if ((element as HTMLElement).isContentEditable) {
      const editable = element as HTMLElement
      editable.focus()
      editable.textContent = value
      editable.dispatchEvent(new InputEvent("input", { bubbles: true, data: value, inputType: "insertText" }))
      editable.dispatchEvent(new Event("change", { bubbles: true }))
      return { ok: true }
    }
    if (tag === "a" || tag === "button") {
      ;(element as HTMLElement).click()
      return { ok: true }
    }
    return { ok: false, error: `Element <${tag}> does not accept a value.` }
  }

  function pageText(maxChars = 50_000) {
    const candidates = [
      document.querySelector("article"),
      document.querySelector("main"),
      document.querySelector('[role="main"]'),
      document.body,
    ].filter((item): item is HTMLElement => item instanceof HTMLElement)
    const evaluated = candidates.map((element) => ({
      element,
      text: (element.innerText ?? "").replace(/\n{3,}/g, "\n\n").trim(),
    }))
    const source =
      evaluated.find((item) => item.element.tagName !== "BODY" && item.text.length >= 200) ??
      evaluated.find((item) => item.text.length > 0) ??
      evaluated[0]
    if (!source) return { text: "", title: document.title, url: location.href, source: "body" }
    const text = source.text
    const cut = text.lastIndexOf("\n", maxChars)
    const truncated =
      text.length > maxChars ? `${text.slice(0, cut > 0 ? cut : maxChars)}\n\n[truncated]` : text
    return {
      text: truncated,
      title: document.title,
      url: location.href,
      source: source.element.tagName.toLowerCase(),
    }
  }

  function dispatchMouse(element: Element, type: string, x: number, y: number): void {
    element.dispatchEvent(
      new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        view: window,
        clientX: x,
        clientY: y,
      }),
    )
  }

  function dispatchPointer(
    element: Element,
    type: string,
    x: number,
    y: number,
    buttons: number,
  ): void {
    if (typeof PointerEvent !== "function") return
    element.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        view: window,
        clientX: x,
        clientY: y,
        pointerId: 1,
        pointerType: "mouse",
        isPrimary: true,
        button: 0,
        buttons,
      }),
    )
  }

  function clickRef(ref: string): { ok: boolean; error?: string } {
    const element = liveElement(ref)
    if (!element) return { ok: false, error: staleError(ref) }
    element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" as ScrollBehavior })
    const rect = element.getBoundingClientRect()
    const x = rect.x + rect.width / 2
    const y = rect.y + rect.height / 2
    dispatchPointer(element, "pointerover", x, y, 0)
    dispatchMouse(element, "mouseover", x, y)
    dispatchMouse(element, "mousemove", x, y)
    dispatchPointer(element, "pointerdown", x, y, 1)
    dispatchMouse(element, "mousedown", x, y)
    dispatchPointer(element, "pointerup", x, y, 0)
    dispatchMouse(element, "mouseup", x, y)
    const clickable = element as HTMLElement
    if (typeof clickable.click === "function") clickable.click()
    else dispatchMouse(element, "click", x, y)
    return { ok: true }
  }

  function hoverRef(ref: string): { ok: boolean; error?: string } {
    const element = liveElement(ref)
    if (!element) return { ok: false, error: staleError(ref) }
    element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" as ScrollBehavior })
    const rect = element.getBoundingClientRect()
    const x = rect.x + rect.width / 2
    const y = rect.y + rect.height / 2
    dispatchPointer(element, "pointerover", x, y, 0)
    dispatchMouse(element, "mouseover", x, y)
    dispatchMouse(element, "mousemove", x, y)
    return { ok: true }
  }

  function scrollRef(ref: string): { ok: boolean; error?: string } {
    const element = liveElement(ref)
    if (!element) return { ok: false, error: staleError(ref) }
    element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" as ScrollBehavior })
    return { ok: true }
  }

  function focusRef(ref: string): { ok: boolean; error?: string } {
    const element = liveElement(ref)
    if (!element) return { ok: false, error: staleError(ref) }
    element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" as ScrollBehavior })
    if (element instanceof HTMLElement) element.focus({ preventScroll: true })
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
      try {
        const length = element.value.length
        element.setSelectionRange(length, length)
      } catch {
        // Tipos sem seleção (number, date, ...) não aceitam setSelectionRange.
      }
    }
    return { ok: true }
  }

  function uploadFiles(
    ref: string,
    files: Array<{ data: string; name: string; mimeType?: string }>,
  ): { ok: boolean; target?: string; error?: string } {
    const element = liveElement(ref)
    if (!element) return { ok: false, error: staleError(ref) }
    let transfer: DataTransfer
    try {
      transfer = new DataTransfer()
      for (const file of files) {
        const binary = atob(file.data)
        const bytes = new Uint8Array(binary.length)
        for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
        transfer.items.add(new File([bytes], file.name, { type: file.mimeType || "application/octet-stream" }))
      }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "Failed to build the file." }
    }

    const input =
      element instanceof HTMLInputElement && element.type === "file"
        ? element
        : element.querySelector<HTMLInputElement>('input[type="file"]')
    if (input) {
      input.files = transfer.files
      input.dispatchEvent(new Event("input", { bubbles: true }))
      input.dispatchEvent(new Event("change", { bubbles: true }))
      return { ok: true, target: "input" }
    }

    const rect = element.getBoundingClientRect()
    const init: DragEventInit = {
      bubbles: true,
      cancelable: true,
      clientX: rect.x + rect.width / 2,
      clientY: rect.y + rect.height / 2,
      dataTransfer: transfer,
    }
    element.dispatchEvent(new DragEvent("dragenter", init))
    element.dispatchEvent(new DragEvent("dragover", init))
    element.dispatchEvent(new DragEvent("drop", init))
    return { ok: true, target: "drop" }
  }

  ;(window as unknown as { __piA11y: unknown }).__piA11y = {
    generate,
    find,
    resolve,
    setValue,
    pageText,
    clickRef,
    hoverRef,
    scrollRef,
    focusRef,
    uploadFiles,
  }
}

install()
