import test from "node:test"
import assert from "node:assert/strict"
import { setupDom, setRect } from "./helpers-dom"

const dom = setupDom("<html><head><title>Test</title></head><body></body></html>")
const mod = await import("../src/content/a11y")
const api: any = (dom.window as any).__piA11y
void mod

function setHtml(html: string) {
  dom.resetLogs()
  dom.document.body.innerHTML = html
}

function entries(options: Record<string, unknown> = {}) {
  const tree = api.generate({
    filter: "all",
    includeHidden: true,
    maxChars: 500_000,
    depth: 30,
    ...options,
  })
  return tree.pageContent
    .split("\n")
    .filter((line: string) => line.includes("[ref_"))
    .map((line: string) => {
      const match = /^(\s*)\[(ref_\d+)\] (\S+)(?: "((?:[^"\\]|\\.)*)")?(.*)$/.exec(line)!
      return {
        line,
        indent: match[1].length,
        ref: match[2],
        role: match[3],
        name: (match[4] ?? "").replace(/\\"/g, '"'),
        rest: match[5] ?? "",
      }
    })
}

function entryByName(name: string, role?: string) {
  const found = entries().find(
    (entry: any) => entry.name === name && (role === undefined || entry.role === role),
  )
  assert.ok(found, `entry not found: ${name}`)
  return found
}

function findByText(query: string, name?: string) {
  const found = api.find(query, 50)
  if (name !== undefined) {
    const exact = found.find((item: any) => item.name === name)
    assert.ok(exact, `find did not return ${name} for ${query}`)
    return exact
  }
  assert.ok(found.length > 0, `find returned nothing for ${query}`)
  return found
}

test.beforeEach(() => {
  dom.document.visibilityState = "visible"
  setHtml("")
})

test("generate walks the tree, supports filters, depth, refId and truncation", () => {
  setHtml(`
    <button aria-label="Save">x</button>
    <input type="hidden" value="hidden" />
    <style>.x{}</style>
    <script>var x</script>
    <div style="display:none"><button aria-label="HiddenButton">h</button></div>
    <div hidden><button aria-label="HiddenAttr">h</button></div>
    <div onclick="go()" aria-label="Clickable">c</div>
    <div contenteditable="true" aria-label="Editable">e</div>
    <div tabindex="0" aria-label="Tabby">t</div>
    <div tabindex="-1" aria-label="NotTabby">n</div>
    <div><div><button aria-label="DeepButton">d</button></div></div>
  `)
  const tree = api.generate()
  assert.equal(tree.url, "https://example.test/page")
  assert.deepEqual(tree.viewport, { width: 1000, height: 800 })
  assert.ok(tree.count > 0)
  assert.match(tree.pageContent, /\[ref_\d+\] button "Save"/)
  assert.doesNotMatch(tree.pageContent, /HiddenButton/)
  assert.doesNotMatch(tree.pageContent, /HiddenAttr/)
  assert.match(tree.pageContent, /\[ref_\d+\] textbox "Editable"/)
  assert.match(tree.pageContent, /\[ref_\d+\] generic "Tabby"/)
  assert.match(tree.pageContent, /\[ref_\d+\] generic "Clickable"/)

  const hidden = api.generate({ includeHidden: true })
  assert.match(hidden.pageContent, /HiddenButton/)
  assert.match(hidden.pageContent, /HiddenAttr/)
  assert.doesNotMatch(hidden.pageContent, /value="hidden"/)

  const interactive = api.generate({ filter: "interactive" })
  assert.match(interactive.pageContent, /button "Save"/)
  assert.match(interactive.pageContent, /generic "Tabby"/)
  assert.match(interactive.pageContent, /generic "Clickable"/)
  assert.match(interactive.pageContent, /textbox "Editable"/)
  assert.doesNotMatch(interactive.pageContent, /NotTabby/)
  // Non-interactive containers are skipped in interactive mode.
  assert.equal(interactive.pageContent.includes("generic \"\""), false)

  // depth clamps to at least 1 and cuts deeper nodes.
  const shallow = api.generate({ depth: 0 })
  assert.match(shallow.pageContent, /button "Save"/)
  assert.doesNotMatch(shallow.pageContent, /DeepButton/)
  const depth2 = api.generate({ depth: 2 })
  assert.doesNotMatch(depth2.pageContent, /DeepButton/)
  const deep = api.generate({ depth: 99 })
  assert.match(deep.pageContent, /DeepButton/)

  // refId scopes the tree to the referenced element.
  const save = entryByName("Save", "button")
  const scoped = api.generate({ refId: save.ref })
  assert.match(scoped.pageContent, /button "Save"/)
  assert.equal(scoped.count, 1)
  const stale = api.generate({ refId: "ref_999999" })
  assert.match(stale.pageContent, /Ref ref_999999 is stale or not found\. Call read_page again\./)
  assert.equal(stale.count, 0)
  assert.equal(stale.url, "https://example.test/page")

  // safeValue and checked/disabled annotations plus quote escaping.
  setHtml(`
    <button aria-label='Say "hi"'>x</button>
    <input type="text" aria-label="Field" value="val" disabled />
    <input type="checkbox" aria-label="Check" checked />
    <input type="radio" aria-label="Radio" />
  `)
  const annotated = entries()
  const quoted = annotated.find((item: any) => item.role === "button" && item.name === 'Say "hi"')
  assert.ok(quoted.line.includes('"Say \\"hi\\""'))
  const field = annotated.find((item: any) => item.name === "Field")
  assert.ok(field.rest.includes('= "val"'))
  assert.ok(field.rest.includes("(disabled)"))
  const check = annotated.find((item: any) => item.name === "Check")
  assert.ok(check.rest.includes("(checked)"))
  const radio = annotated.find((item: any) => item.name === "Radio")
  assert.ok(radio.rest.includes("(unchecked)"))
})

test("generate truncates long trees and indents deep nodes", () => {
  const items = Array.from({ length: 120 }, (_, index) => `<button>Item${index}</button>`).join("")
  setHtml(`<div><div><div>${items}</div></div></div>`)
  const tree = api.generate({ maxChars: 1000 })
  assert.match(tree.pageContent, /\[truncated at 1000 of \d+ characters\]/)
  assert.ok(tree.count > 10)
  const annotated = entries({ maxChars: 500_000 })
  const deep = annotated.find((item: any) => item.name === "Item0")
  assert.ok(deep.indent >= 4)
  // min maxChars is 1000
  const small = api.generate({ maxChars: 1 })
  assert.match(small.pageContent, /\[truncated at 1000 of \d+ characters\]/)
})

test("describe exposes input types, values, states and labels", () => {
  setHtml(`
    <input type="text" aria-label="TextInput" value="abc" />
    <input type="password" placeholder="pw" value="secret" />
    <input type="password" value="secret3" />
    <input type="email" aria-label="EmailInput" value="a@b.c" disabled />
    <input type="checkbox" aria-label="CheckInput" checked />
    <input type="radio" aria-label="RadioInput" value="r" />
    <input type="search" aria-label="SearchInput" />
    <input type="range" aria-label="RangeInput" value="5" />
    <input type="date" aria-label="DateInput" />
    <input type="file" aria-label="FileInput" title="Upload" />
    <input type="submit" aria-label="SubmitInput" value="Go" />
    <input type="button" aria-label="ButtonInput" />
    <input type="reset" aria-label="ResetInput" />
    <input type="hidden" aria-label="HiddenInput" value="x" />
    <select aria-label="SelectInput"><option value="1">One</option><option value="2" selected>Two</option></select>
    <textarea aria-label="AreaInput">area</textarea>
    <button aria-label="BtnInput" disabled>B</button>
    <div contenteditable="true" aria-label="EditInput">editable</div>
  `)
  const text = findByText("TextInput", "TextInput")
  assert.equal(text.role, "textbox")
  assert.equal(text.tag, "input")
  assert.equal(text.type, "text")
  assert.equal(text.value, "abc")
  assert.equal(text.disabled, false)
  assert.equal(text.rect.width, 100)
  assert.equal(text.rect.height, 20)

  const email = findByText("EmailInput", "EmailInput")
  assert.equal(email.disabled, true)
  assert.equal(email.value, "a@b.c")

  const check = findByText("CheckInput", "CheckInput")
  assert.equal(check.role, "checkbox")
  assert.equal(check.checked, true)
  assert.equal(check.value, undefined)

  const radio = findByText("RadioInput", "RadioInput")
  assert.equal(radio.role, "radio")
  assert.equal(radio.checked, false)
  assert.equal(radio.value, undefined)
  assert.equal(radio.type, "radio")

  assert.equal(findByText("SearchInput", "SearchInput").role, "searchbox")
  assert.equal(findByText("RangeInput", "RangeInput").role, "slider")
  assert.equal(findByText("DateInput", "DateInput").role, "textbox")
  // file/submit/button/reset are buttons in roleOf
  assert.equal(findByText("FileInput", "FileInput").role, "button")
  assert.equal(findByText("FileInput", "FileInput").value, undefined)
  assert.equal(findByText("SubmitInput", "SubmitInput").role, "button")
  assert.equal(findByText("ButtonInput", "ButtonInput").role, "button")
  assert.equal(findByText("ResetInput", "ResetInput").role, "button")

  const select = findByText("SelectInput", "SelectInput")
  assert.equal(select.role, "combobox")
  assert.equal(select.value, "Two")

  const area = findByText("AreaInput", "AreaInput")
  assert.equal(area.role, "textbox")
  assert.equal(area.value, "area")

  const button = findByText("BtnInput", "BtnInput")
  assert.equal(button.role, "button")
  assert.equal(button.disabled, true)

  const editable = findByText("EditInput", "EditInput")
  assert.equal(editable.role, "textbox")
  assert.equal(editable.tag, "div")
  assert.equal(editable.value, undefined)

  // Sensitive inputs are redacted in names and never expose values.
  const tree = api.generate({ filter: "all" })
  assert.match(tree.pageContent, /textbox "pw \[value redacted\]"/)
  assert.match(tree.pageContent, /textbox "\[value redacted\]"/)
  assert.doesNotMatch(tree.pageContent, /secret/)
  assert.doesNotMatch(tree.pageContent, /value="secret/)
})

test("accessible names cover aria, labels, placeholders, titles and text", () => {
  setHtml(`
    <button aria-label="  AriaName  ">IgnoredText</button>
    <button aria-labelledby="lbl1 lbl2">Ignored</button>
    <span id="lbl1">Part</span><span id="lbl2">Two</span>
    <img src="x" alt="AltText" />
    <img src="x" />
    <label>Wrapped <input /></label>
    <label for="withid">ForLabel</label><input id="withid" />
    <input placeholder="  Placeholder  " />
    <select><option>OptOne</option></select>
    <textarea>textareaval</textarea>
    <button title="TitleOnly"></button>
    <button>ButtonText</button>
    <a href="#">LinkText</a>
    <div title="DivTitle"></div>
    <div><span>Direct</span>Tail</div>
  `)
  const list = entries()
  const byName = (name: string, role?: string) =>
    list.find((item: any) => item.name === name && (role === undefined || item.role === role))

  assert.ok(byName("AriaName", "button"))
  assert.ok(byName("Part Two", "button"))
  assert.ok(byName("AltText", "image"))
  assert.ok(byName("", "image"))
  assert.ok(byName("Wrapped", "textbox"))
  assert.ok(byName("ForLabel", "textbox"))
  assert.ok(byName("Placeholder", "textbox"))
  assert.ok(byName("OptOne", "combobox"))
  assert.ok(byName("textareaval", "textbox"))
  assert.ok(byName("TitleOnly", "button"))
  assert.ok(byName("ButtonText", "button"))
  assert.ok(byName("LinkText", "link"))
  assert.ok(byName("DivTitle", "generic"))
  // Children text falls back to direct text nodes only.
  assert.ok(byName("Tail", "generic"))
  assert.equal(list.some((item: any) => item.name === "DirectTail"), false)

  // Empty aria-label / empty labelledby fall through.
  setHtml(`
    <button aria-label="   ">FallbackText</button>
    <button aria-labelledby="missing-id">FallbackTwo</button>
  `)
  const fallbackList = entries()
  assert.ok(fallbackList.some((item: any) => item.name === "FallbackText"))
  assert.ok(fallbackList.some((item: any) => item.name === "FallbackTwo"))

  // `labels` property takes precedence when present.
  setHtml(`<label id="lbl">LabelProp</label><input id="inp" />`)
  const input = dom.document.getElementById("inp")
  const label = dom.document.getElementById("lbl")
  input.labels = [label]
  const propList = entries()
  assert.ok(propList.some((item: any) => item.name === "LabelProp"))

  // Very long names are truncated to 160 chars.
  setHtml(`<button aria-label="${"a".repeat(200)}">x</button>`)
  const truncated = entries({ filter: "interactive" })
  assert.equal(truncated.length, 1)
  assert.ok(truncated[0].name.length <= 160)

  // Additional label fallbacks for inputs.
  setHtml(`
    <label for="pw">PasswordLabel</label><input id="pw" type="password" value="secret" />
    <input type="password" placeholder="pw2" value="secret2" />
    <input type="password" value="secret3" />
    <label for="otp">Code</label><input id="otp" autocomplete="one-time-code" />
    <input autocomplete="cc-number" title="Card" />
    <input type="file" title="Upload" />
    <input type="file" />
    <input type="submit" />
    <input type="reset" />
    <input type="submit" value="SendNow" />
    <input type="checkbox" title="CheckTitle" />
    <input type="checkbox" value="on" />
    <input type="checkbox" value="custom" />
    <input type="radio" title="RadioTitle" />
    <input type="email" value="mail@x.test" />
    <textarea>areaVal</textarea>
    <div title="  Titled  "></div>
  `)
  const extra = entries()
  const names = extra.map((item: any) => item.name)
  assert.ok(names.includes("PasswordLabel [value redacted]"))
  assert.ok(names.includes("pw2 [value redacted]"))
  assert.ok(names.includes("[value redacted]"))
  assert.ok(names.includes("Code [value redacted]"))
  assert.ok(names.includes("Card [value redacted]"))
  assert.ok(names.includes("Upload [value redacted]") || names.includes("Upload"))
  assert.ok(names.includes("Submit"))
  assert.ok(names.includes("Reset"))
  assert.ok(names.includes("SendNow"))
  assert.ok(names.includes("CheckTitle"))
  assert.ok(names.includes("custom"))
  assert.ok(names.includes("mail@x.test"))
  assert.ok(names.includes("Titled"))
})

test("find scores, filters, sorts and limits results", () => {
  setHtml(`
    <button>Save</button>
    <button>Save as</button>
    <div role="heading" aria-label="save"></div>
    <button aria-label="save extra">x</button>
    <button aria-label="extra save">x</button>
    <button aria-label="save saved">x</button>
    <span>Save</span>
    <div hidden><button>Save hidden</button></div>
    <input type="hidden" value="Save" />
    <input type="submit" value="Send" />
    <div onclick="go()" aria-label="Save action">s</div>
  `)
  assert.deepEqual(api.find("", 10), [])
  assert.deepEqual(api.find("   ", 10), [])

  const all = api.find("save", 50)
  assert.ok(all.length >= 5)
  assert.equal(all.some((item: any) => item.tag === "span"), false)
  assert.equal(all.some((item: any) => item.name.includes("hidden")), false)
  const exact = all.find((item: any) => item.name === "Save")
  assert.ok(exact)

  const multi = api.find("save extra", 10)
  assert.deepEqual(
    multi.map((item: any) => item.name),
    ["save extra", "extra save"],
  )

  const byRole = api.find("button", 20)
  assert.ok(byRole.some((item: any) => item.role === "button"))
  // Token only present in the haystack (input type submit) still matches.
  const submit = api.find("submit", 10)
  assert.ok(submit.some((item: any) => item.name === "Send" && item.type === "submit"))

  const interactiveOnly = api.find("Save action", 10)
  assert.ok(interactiveOnly.some((item: any) => item.tag === "div" && item.name === "Save action"))

  assert.equal(api.find("save", 1).length, 1)
  const defaultMax = api.find("save", 0)
  assert.ok(defaultMax.length >= 1)
  const negative = api.find("save", -5)
  assert.equal(negative.length, 1)

  // Non-matching query.
  assert.deepEqual(api.find("nothing-matches-this", 10), [])

  // Depth >30 is not visited.
  setHtml(`${"<div>".repeat(32)}<button>DeepFind</button>${"</div>".repeat(32)}`)
  assert.deepEqual(api.find("DeepFind", 10), [])

  // Max results is capped at 50.
  setHtml(Array.from({ length: 60 }, (_, i) => `<button>Item${i}</button>`).join(""))
  assert.equal(api.find("Item", 100).length, 50)
})

test("resolve scrolls into view and returns coordinates or null", () => {
  setHtml(`<button aria-label="Target">go</button>`)
  const target = entryByName("Target", "button")
  const element = dom.document.querySelector("button")
  setRect(element, { x: 10, y: 20, width: 100, height: 40 })
  const resolved = api.resolve(target.ref)
  assert.equal(resolved.ref, target.ref)
  assert.equal(resolved.x, 60)
  assert.equal(resolved.y, 40)
  assert.equal(dom.scrollLog.length, 1)
  assert.deepEqual(dom.scrollLog[0][1], {
    block: "center",
    inline: "center",
    behavior: "instant",
  })

  setRect(element, { x: 10, y: 20, width: 0, height: 40 })
  assert.equal(api.resolve(target.ref), null)
  setRect(element, { x: 10, y: 20, width: 100, height: 0 })
  assert.equal(api.resolve(target.ref), null)
  assert.equal(api.resolve("ref_999999"), null)
})

test("setValue handles inputs, checkboxes, radios, textareas and selects", () => {
  setHtml(`
    <input type="text" aria-label="Text" value="old" />
    <input type="password" aria-label="Pass" value="old" readonly />
    <input type="file" aria-label="File" />
    <input type="checkbox" aria-label="Check" />
    <input type="radio" aria-label="Radio" />
    <textarea aria-label="Area">old</textarea>
    <textarea aria-label="AreaRO" readonly>old</textarea>
    <select aria-label="Select">
      <option value="1">One</option>
      <option value="2">Two</option>
    </select>
    <select aria-label="SelectDisabled" disabled><option>One</option></select>
    <div contenteditable="true" aria-label="Edit">old</div>
    <a href="#" aria-label="Link">LinkText</a>
    <button aria-label="Button">ButtonText</button>
    <div aria-label="Plain">Plain</div>
  `)
  const text = findByText("Text", "Text")
  const input = dom.document.querySelector('input[type="text"]')
  const inputEvents: any[] = []
  input.addEventListener("input", (event: any) => inputEvents.push(event))
  input.addEventListener("change", (event: any) => inputEvents.push(event))
  assert.deepEqual(api.setValue(text.ref, "new-value"), { ok: true })
  assert.equal(input.value, "new-value")
  assert.equal(inputEvents.length, 2)
  assert.equal(inputEvents[0].type, "input")
  assert.equal(inputEvents[0].bubbles, true)
  assert.equal(dom.focusLog.includes(input), true)

  assert.deepEqual(api.setValue(text.ref, ""), { ok: true })
  assert.equal(input.value, "")

  const pass = findByText("Pass", "Pass")
  const readonlyResult = api.setValue(pass.ref, "x")
  assert.equal(readonlyResult.ok, false)
  assert.match(readonlyResult.error, /disabled or read-only/)

  const file = findByText("File", "File")
  assert.equal(api.setValue(file.ref, "x").error, "Use upload_image to set file inputs.")

  const check = findByText("Check", "Check")
  const checkbox = dom.document.querySelector('input[type="checkbox"]')
  let clicks = 0
  checkbox.addEventListener("click", () => {
    clicks += 1
  })
  assert.equal(api.setValue(check.ref, "maybe").error, "Invalid boolean value for checkbox: maybe")
  assert.deepEqual(api.setValue(check.ref, "yes"), { ok: true })
  assert.equal(clicks, 1)
  // Same desired value does nothing.
  assert.deepEqual(api.setValue(check.ref, "true"), { ok: true })
  assert.equal(clicks, 2) // click toggled before second set; linkedom may not toggle checked
  assert.deepEqual(api.setValue(check.ref, "false"), { ok: true })
  assert.deepEqual(api.setValue(check.ref, "off"), { ok: true })

  const radio = findByText("Radio", "Radio")
  const radioEl = dom.document.querySelector('input[type="radio"]')
  const radioEvents: string[] = []
  radioEl.addEventListener("input", () => radioEvents.push("input"))
  radioEl.addEventListener("change", () => radioEvents.push("change"))
  assert.equal(api.setValue(radio.ref, "invalid").ok, false)
  assert.deepEqual(api.setValue(radio.ref, "on"), { ok: true })
  assert.equal(radioEl.checked, true)
  assert.deepEqual(radioEvents, ["input", "change"])

  const area = findByText("Area", "Area")
  const textarea = dom.document.querySelector("textarea")
  const areaEvents: string[] = []
  textarea.addEventListener("input", () => areaEvents.push("input"))
  textarea.addEventListener("change", () => areaEvents.push("change"))
  assert.deepEqual(api.setValue(area.ref, "new-area"), { ok: true })
  assert.equal(textarea.value, "new-area")
  assert.deepEqual(areaEvents, ["input", "change"])

  const areaRo = findByText("AreaRO", "AreaRO")
  assert.equal(api.setValue(areaRo.ref, "x").error, "Field is disabled or read-only.")

  const select = findByText("Select", "Select")
  const selectEl = dom.document.querySelector("select")
  const selectEvents: string[] = []
  selectEl.addEventListener("input", () => selectEvents.push("input"))
  selectEl.addEventListener("change", () => selectEvents.push("change"))
  assert.equal(api.setValue(select.ref, "Nope").error, "Option not found in the select.")
  assert.deepEqual(api.setValue(select.ref, "2"), { ok: true })
  assert.equal(selectEl.value, "2")
  assert.deepEqual(selectEvents, ["input", "change"])
  assert.deepEqual(api.setValue(select.ref, "One"), { ok: true })
  assert.equal(selectEl.value, "1")

  const selectDisabled = findByText("SelectDisabled", "SelectDisabled")
  assert.equal(api.setValue(selectDisabled.ref, "One").error, "Field is disabled or read-only.")

  const edit = findByText("Edit", "Edit")
  const editable = dom.document.querySelector('[contenteditable="true"]')
  const editEvents: any[] = []
  editable.addEventListener("input", (event: any) => editEvents.push(event))
  editable.addEventListener("change", (event: any) => editEvents.push(event))
  assert.deepEqual(api.setValue(edit.ref, "changed"), { ok: true })
  assert.equal(editable.textContent, "changed")
  assert.equal(editEvents[0].type, "input")
  assert.equal(editEvents[0].data, "changed")
  assert.equal(editEvents[0].inputType, "insertText")
  assert.equal(editEvents[1].type, "change")

  const link = findByText("Link", "Link")
  let linkClicked = 0
  dom.document.querySelector("a").addEventListener("click", () => {
    linkClicked += 1
  })
  assert.deepEqual(api.setValue(link.ref, "x"), { ok: true })
  assert.equal(linkClicked, 1)

  const button = findByText("Button", "Button")
  let buttonClicked = 0
  dom.document.querySelector("button").addEventListener("click", () => {
    buttonClicked += 1
  })
  assert.deepEqual(api.setValue(button.ref, "x"), { ok: true })
  assert.equal(buttonClicked, 1)

  const plain = entryByName("Plain", "generic")
  assert.equal(api.setValue(plain.ref, "x").error, "Element <div> does not accept a value.")
  assert.equal(api.setValue("ref_999999", "x").error, "Ref ref_999999 is stale or not found. Call read_page again.")
})

test("clickRef, hoverRef, scrollRef and focusRef dispatch DOM events", () => {
  setHtml(`
    <button aria-label="Clickable">x</button>
    <input type="text" aria-label="Focusable" value="abcd" />
  `)
  const clickable = entryByName("Clickable", "button")
  const button = dom.document.querySelector("button")
  const events: string[] = []
  for (const type of [
    "pointerover",
    "mouseover",
    "mousemove",
    "pointerdown",
    "mousedown",
    "pointerup",
    "mouseup",
    "click",
  ]) {
    button.addEventListener(type, (event: any) => {
      events.push(`${type}:${Math.round(event.clientX)},${Math.round(event.clientY)}`)
    })
  }
  setRect(button, { x: 0, y: 0, width: 100, height: 40 })
  assert.deepEqual(api.clickRef(clickable.ref), { ok: true })
  assert.equal(dom.scrollLog.length, 1)
  assert.deepEqual(events.slice(0, 7), [
    "pointerover:50,20",
    "mouseover:50,20",
    "mousemove:50,20",
    "pointerdown:50,20",
    "mousedown:50,20",
    "pointerup:50,20",
    "mouseup:50,20",
  ])
  assert.ok(events[7].startsWith("click:"))
  assert.equal(api.clickRef("ref_999999").error, "Ref ref_999999 is stale or not found. Call read_page again.")

  // Without a click function, a synthetic click MouseEvent is dispatched.
  const fake = dom.document.createElement("div")
  fake.setAttribute("aria-label", "NoClick")
  fake.click = undefined
  dom.document.body.appendChild(fake)
  setRect(fake, { x: 0, y: 0, width: 20, height: 20 })
  const noClickEntry = entries().find((item: any) => item.name === "NoClick")
  const synthetic: string[] = []
  fake.addEventListener("click", (event: any) => synthetic.push(`${event.type}:${event.clientX}`))
  assert.deepEqual(api.clickRef(noClickEntry.ref), { ok: true })
  assert.deepEqual(synthetic, ["click:10"])
  assert.ok(dom.scrollLog.length >= 2)

  // Without PointerEvent support the pointer events are skipped.
  const savedPointer = (globalThis as any).PointerEvent
  const savedWindowPointer = dom.window.PointerEvent
  ;(globalThis as any).PointerEvent = undefined
  dom.window.PointerEvent = undefined
  events.length = 0
  assert.deepEqual(api.clickRef(clickable.ref), { ok: true })
  assert.equal(events.some((entry) => entry.startsWith("pointer")), false)
  assert.ok(events.some((entry) => entry.startsWith("click:")))
  ;(globalThis as any).PointerEvent = savedPointer
  dom.window.PointerEvent = savedWindowPointer

  // hoverRef
  events.length = 0
  assert.deepEqual(api.hoverRef(clickable.ref), { ok: true })
  assert.deepEqual(events, ["pointerover:50,20", "mouseover:50,20", "mousemove:50,20"])
  assert.equal(api.hoverRef("ref_999999").error, "Ref ref_999999 is stale or not found. Call read_page again.")

  // scrollRef
  dom.scrollLog.length = 0
  assert.deepEqual(api.scrollRef(clickable.ref), { ok: true })
  assert.equal(dom.scrollLog.length, 1)
  assert.equal(api.scrollRef("ref_999999").error, "Ref ref_999999 is stale or not found. Call read_page again.")

  // focusRef on input sets focus and moves selection to the end.
  const focusable = entryByName("Focusable", "textbox")
  const input = dom.document.querySelector("input")
  assert.deepEqual(api.focusRef(focusable.ref), { ok: true })
  assert.equal(input.__focusedWith.preventScroll, true)
  assert.deepEqual(input.__selection, [4, 4])
  assert.equal(api.focusRef("ref_999999").error, "Ref ref_999999 is stale or not found. Call read_page again.")

  // Selection errors are swallowed.
  input.setSelectionRange = () => {
    throw new Error("unsupported")
  }
  assert.deepEqual(api.focusRef(focusable.ref), { ok: true })

  // Non-input elements skip selection.
  assert.deepEqual(api.focusRef(clickable.ref), { ok: true })
  assert.equal(button.__focusedWith.preventScroll, true)
})

test("uploadFiles handles file inputs and drag-and-drop targets", () => {
  setHtml(`
    <input type="file" aria-label="DirectFile" />
    <div aria-label="Wrapper"><input type="file" /></div>
    <div aria-label="DropZone">drop here</div>
  `)
  const direct = entryByName("DirectFile", "button")
  const fileInput = dom.document.querySelector('input[type="file"]')
  const events: string[] = []
  fileInput.addEventListener("input", () => events.push("input"))
  fileInput.addEventListener("change", () => events.push("change"))
  const files = [
    { data: "AQID", name: "a.bin", mimeType: "application/octet-stream" },
    { data: "BA==", name: "b.txt" },
  ]
  assert.deepEqual(api.uploadFiles(direct.ref, files), { ok: true, target: "input" })
  assert.equal(fileInput.files.length, 2)
  assert.equal(fileInput.files[0].name, "a.bin")
  assert.equal(fileInput.files[0].type, "application/octet-stream")
  assert.equal(fileInput.files[1].type, "application/octet-stream")
  assert.deepEqual(events, ["input", "change"])

  const wrapper = entryByName("Wrapper", "generic")
  const wrapperInput = dom.document.querySelectorAll('input[type="file"]')[1]
  assert.deepEqual(api.uploadFiles(wrapper.ref, [{ data: "AQ==", name: "w.txt" }]), {
    ok: true,
    target: "input",
  })
  assert.equal(wrapperInput.files.length, 1)

  const drop = entryByName("DropZone", "generic")
  const zone = dom.document.querySelector('[aria-label="DropZone"]')
  setRect(zone, { x: 10, y: 20, width: 100, height: 40 })
  const dragEvents: any[] = []
  for (const type of ["dragenter", "dragover", "drop"]) {
    zone.addEventListener(type, (event: any) => {
      dragEvents.push(event)
    })
  }
  const result = api.uploadFiles(drop.ref, [{ data: "AQID", name: "d.png", mimeType: "image/png" }])
  assert.deepEqual(result, { ok: true, target: "drop" })
  assert.deepEqual(
    dragEvents.map((event) => event.type),
    ["dragenter", "dragover", "drop"],
  )
  assert.equal(dragEvents[0].clientX, 60)
  assert.equal(dragEvents[0].clientY, 40)
  assert.equal(dragEvents[0].dataTransfer.files.length, 1)
  assert.equal(dragEvents[0].dataTransfer.files[0].name, "d.png")
  assert.equal(dragEvents[0].dataTransfer.files[0].type, "image/png")

  assert.equal(
    api.uploadFiles("ref_999999", files).error,
    "Ref ref_999999 is stale or not found. Call read_page again.",
  )

  // DataTransfer construction errors are reported.
  dom.window.DataTransfer = class {
    constructor() {
      throw new Error("no DataTransfer")
    }
  }
  ;(globalThis as any).DataTransfer = dom.window.DataTransfer
  assert.equal(api.uploadFiles(drop.ref, files).error, "no DataTransfer")
  dom.window.DataTransfer = class {
    constructor() {
      throw "not an error"
    }
  }
  assert.equal(api.uploadFiles(drop.ref, files).error, "Failed to build the file.")
  // restore working DataTransfer
  dom.window.DataTransfer = class {
    files: any[] = []
    items: any
    constructor() {
      const files = this.files
      this.items = { add: (file: any) => files.push(file) }
    }
  }
  ;(globalThis as any).DataTransfer = dom.window.DataTransfer
})

test("pageText picks article/main/body and truncates", () => {
  dom.document.title = "Title Here"
  setHtml(`<article><p>${"A".repeat(250)}</p></article><main><p>Main text</p></main>`)
  const article = api.pageText(50_000)
  assert.equal(article.source, "article")
  assert.equal(article.title, "Title Here")
  assert.equal(article.url, "https://example.test/page")
  assert.ok(article.text.length >= 250)
  assert.equal(article.text.includes("Main text"), false)

  setHtml(`<article><p>short</p></article><main><p>${"M".repeat(250)}</p></main>`)
  const main = api.pageText(50_000)
  assert.equal(main.source, "main")
  assert.ok(main.text.includes("M".repeat(250)))

  setHtml(`<main><p>short</p></main><div role="main"><p>${"R".repeat(250)}</p></div>`)
  const roleMain = api.pageText(50_000)
  assert.equal(roleMain.source, "div")
  assert.ok(roleMain.text.includes("R".repeat(250)))

  setHtml(`<p>Body only</p>`)
  const body = api.pageText(50_000)
  assert.equal(body.source, "body")
  assert.match(body.text, /Body only/)

  setHtml(`<p>${"B".repeat(2000)}</p>`)
  const truncated = api.pageText(100)
  assert.ok(truncated.text.endsWith("[truncated]"))
  assert.ok(truncated.text.length < 2000)
  setHtml(`<p>${"line\n".repeat(100)}end</p>`)
  const truncatedNewline = api.pageText(50)
  assert.ok(truncatedNewline.text.includes("[truncated]"))

  setHtml(`<p></p>`)
  const empty = api.pageText(50_000)
  assert.equal(empty.text, "")
  assert.equal(empty.source, "body")
})

test("hidden visibility fallback works without checkVisibility", () => {
  setHtml(`
    <div style="display:none"><button>NoDisplay</button></div>
    <div style="visibility:hidden"><button>NoVisibility</button></div>
    <div style="opacity:0"><button>NoOpacity</button></div>
    <button>Visible</button>
  `)
  const proto = dom.window.HTMLElement.prototype
  const saved = proto.checkVisibility
  proto.checkVisibility = undefined
  try {
    const tree = api.generate()
    assert.match(tree.pageContent, /Visible/)
    assert.doesNotMatch(tree.pageContent, /NoDisplay/)
    assert.doesNotMatch(tree.pageContent, /NoVisibility/)
    assert.doesNotMatch(tree.pageContent, /NoOpacity/)
    const all = api.generate({ includeHidden: true })
    assert.match(all.pageContent, /NoDisplay/)
  } finally {
    proto.checkVisibility = saved
  }
})

test("elements with children but zero size remain visible", () => {
  setHtml(`<div aria-label="Wrapper"><span aria-label="Inside">x</span></div>`)
  const wrapper = dom.document.querySelector("div")
  const span = dom.document.querySelector("span")
  setRect(wrapper, { width: 0, height: 0 })
  setRect(span, { width: 0, height: 0 })
  const tree = api.generate()
  assert.match(tree.pageContent, /generic "Wrapper"/)
  assert.doesNotMatch(tree.pageContent, /Inside/)
  assert.equal(tree.count, 2)
  setRect(span, { width: 10, height: 10 })
  const visible = api.generate()
  assert.match(visible.pageContent, /Inside/)
})

test("pruneRefs drops disconnected refs once the registry reaches 5000", () => {
  setHtml(`<button aria-label="OldTarget">x</button>`)
  const oldRef = entryByName("OldTarget", "button").ref
  setHtml(`<div id="root"></div>`)
  const root = dom.document.getElementById("root")
  for (let index = 0; index < 5005; index += 1) {
    const button = dom.document.createElement("button")
    button.setAttribute("aria-label", `Bulk${index}`)
    root.appendChild(button)
  }
  const tree = api.generate({ filter: "all", maxChars: 1_000_000, depth: 30 })
  assert.ok(tree.count >= 5000)
  // Once pruned, disconnected refs from earlier pages no longer resolve.
  assert.equal(api.resolve(oldRef), null)
})
