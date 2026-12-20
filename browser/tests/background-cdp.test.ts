import test, { beforeEach } from "node:test"
import assert from "node:assert/strict"
import { installChrome, settle } from "./helpers-chrome"

const state = installChrome()
const { Cdp } = await import("../src/background/cdp")

const cdp = new Cdp()
let nextTab = 1
function tabId(): number {
  return nextTab++
}

beforeEach(() => {
  state.reset()
})

test("attach: sucesso, idempotência e concorrência", async () => {
  const id = tabId()
  let calls = 0
  state.impl.debuggerAttach = (spec, _version, cb) => {
    calls += 1
    setTimeout(() => {
      state.debuggerAttached.add(spec.tabId)
      cb()
    }, 5)
  }
  await Promise.all([cdp.attach(id), cdp.attach(id)])
  assert.equal(calls, 1)
  await cdp.attach(id)
  assert.equal(calls, 1)
})

test("attach: erros de Another debugger e genérico", async () => {
  const id1 = tabId()
  state.impl.debuggerAttach = (spec, _v, cb) => {
    chrome.runtime.lastError = { message: "Another debugger is already attached" } as any
    cb()
    chrome.runtime.lastError = undefined
  }
  await assert.rejects(() => cdp.attach(id1), /DevTools is open/)

  const id2 = tabId()
  state.impl.debuggerAttach = (_spec, _v, cb) => {
    chrome.runtime.lastError = { message: "permission denied" } as any
    cb()
    chrome.runtime.lastError = undefined
  }
  await assert.rejects(() => cdp.attach(id2), /Could not attach the debugger: permission denied/)
})

test("attach: timeout", async (t) => {
  const id = tabId()
  state.impl.debuggerAttach = () => {
    // nunca chama cb
  }
  t.mock.timers.enable({ apis: ["setTimeout"] })
  try {
    const pending = cdp.attach(id)
    t.mock.timers.tick(10_000)
    await assert.rejects(() => pending, /timeout/)
  } finally {
    t.mock.timers.reset()
  }
})

test("detach, detachAll e no-op", async () => {
  const id = tabId()
  await cdp.attach(id)
  await cdp.detach(id)
  assert.equal(state.calls.debuggerDetach.length, 1)
  await cdp.detach(id)

  const id2 = tabId()
  await cdp.attach(id2)
  await cdp.attach(id)
  await cdp.detachAll()
  assert.ok(state.calls.debuggerDetach.length >= 3)
})

test("command: sucesso, erro e reset de attach em erro de sessão", async () => {
  const id = tabId()
  state.debuggerResponses.set("Runtime.evaluate", { result: { type: "undefined" } })
  const result = await cdp.command(id, "Runtime.evaluate", { expression: "1" })
  assert.deepEqual(result, { result: { type: "undefined" } })

  const id2 = tabId()
  state.debuggerResponses.set("Foo.bar", new Error("Target closed"))
  await assert.rejects(() => cdp.command(id2, "Foo.bar"), /Foo.bar: Target closed/)
  // erro de target fechado reseta attached; próximo comando reanexa
  const before = state.calls.debuggerAttach.length
  await cdp.command(id2, "Foo.ok")
  assert.ok(state.calls.debuggerAttach.length > before)
})

test("command: timeout curto", async () => {
  const id = tabId()
  state.impl.debuggerSendCommand = () => {
    // nunca chama cb
  }
  await assert.rejects(() => cdp.command(id, "Slow.cmd", {}, 15), /Slow.cmd: timed out after 15ms/)
})

test("enableRuntime: habilita, tolera Log.enable falhando e é idempotente", async () => {
  const id = tabId()
  let logCalls = 0
  state.debuggerResponses.set("Log.enable", () => {
    logCalls += 1
    throw new Error("Log domain unavailable")
  })
  await cdp.enableRuntime(id)
  await cdp.enableRuntime(id)
  assert.equal(logCalls, 2)
  const methods = state.calls.debuggerSendCommand.map((call) => call.method)
  assert.equal(methods.filter((m) => m === "Runtime.enable").length, 1)

  // quando Log.enable funciona, fica habilitado e não repete
  state.debuggerResponses.delete("Log.enable")
  const okId = tabId()
  await cdp.enableRuntime(okId)
  await cdp.enableRuntime(okId)
  const logOkCalls = state.calls.debuggerSendCommand.filter((call) => call.method === "Log.enable").length
  assert.equal(logOkCalls, 3)
})

test("enablePage: frameTree, fallback de erro e idempotência", async () => {
  const id = tabId()
  await cdp.enablePage(id)
  await cdp.enablePage(id)
  const methods = state.calls.debuggerSendCommand.map((call) => call.method)
  assert.equal(methods.filter((m) => m === "Page.enable").length, 1)
  assert.ok(methods.includes("Page.getFrameTree"))

  const id2 = tabId()
  state.debuggerResponses.set("Page.getFrameTree", new Error("no tree"))
  await cdp.enablePage(id2)
  assert.equal((await cdp.attach(id2)) ?? null, null)
})

test("enablePage: frameTree sem frame já existente mantém defaults", async () => {
  const id = tabId()
  state.debuggerResponses.set("Page.getFrameTree", {})
  await cdp.enablePage(id)
  assert.equal(await cdp.enableNetwork(id), undefined)
  await cdp.enableNetwork(id)
})

test("enableFocusEmulation: emula uma vez e reaplica após navegação", async () => {
  const id = tabId()
  await cdp.enableFocusEmulation(id)
  await cdp.enableFocusEmulation(id)
  let focusCalls = state.calls.debuggerSendCommand.filter(
    (call) => call.method === "Emulation.setFocusEmulationEnabled",
  ).length
  assert.equal(focusCalls, 1)

  state.events.debuggerEvent.emit({ tabId: id }, "Page.frameNavigated", {
    frame: { id: "frame-2", url: "https://next.example/path", loaderId: "loader-2" },
  })
  await cdp.enableFocusEmulation(id)
  focusCalls = state.calls.debuggerSendCommand.filter(
    (call) => call.method === "Emulation.setFocusEmulationEnabled",
  ).length
  assert.equal(focusCalls, 2)
})

test("evaluate: todos os tipos de retorno", async () => {
  const id = tabId()
  const evalResponse = (result: any, extra: any = {}) =>
    state.debuggerResponses.set("Runtime.evaluate", { result, ...extra })

  evalResponse({ type: "undefined" })
  assert.deepEqual(await cdp.evaluate(id, "undefined"), { value: undefined })

  evalResponse({ type: "number", value: 42 })
  assert.deepEqual(await cdp.evaluate(id, "42"), { value: 42 })

  evalResponse({ type: "object", subtype: "null", value: null })
  assert.deepEqual(await cdp.evaluate(id, "null"), { value: null })

  evalResponse({ type: "object", subtype: "node", description: "<div id=x>" })
  assert.deepEqual(await cdp.evaluate(id, "document.body"), { value: "<div id=x>" })

  evalResponse({ type: "function", description: "function f() {}" })
  assert.deepEqual(await cdp.evaluate(id, "f"), { value: "function f() {}" })

  evalResponse({ type: "bigint", unserializableValue: "123n" })
  assert.deepEqual(await cdp.evaluate(id, "1n"), { value: "123n" })

  evalResponse({ type: "object", description: "Object" })
  assert.deepEqual(await cdp.evaluate(id, "({})"), { value: "Object" })

  evalResponse({ type: "object", objectId: "obj-1", description: "CustomThing" })
  state.debuggerResponses.set("Runtime.callFunctionOn", { result: { value: "{}" } })
  assert.deepEqual(await cdp.evaluate(id, "x"), { value: "CustomThing" })

  state.debuggerResponses.set("Runtime.callFunctionOn", { result: { value: '{"a":1}' } })
  assert.deepEqual(await cdp.evaluate(id, "x"), { value: { a: 1 } })

  state.debuggerResponses.set("Runtime.callFunctionOn", { result: { value: "not-json" } })
  assert.deepEqual(await cdp.evaluate(id, "x"), { value: "not-json" })

  state.debuggerResponses.set("Runtime.callFunctionOn", { result: { value: 7 } })
  assert.deepEqual(await cdp.evaluate(id, "x"), { value: 7 })

  state.debuggerResponses.set("Runtime.callFunctionOn", () => {
    throw new Error("serialization failed")
  })
  assert.deepEqual(await cdp.evaluate(id, "x"), { value: "CustomThing" })

  // sem objectId e sem description
  evalResponse({ type: "object" })
  assert.deepEqual(await cdp.evaluate(id, "x"), { value: undefined })

  // exceptionDetails com e sem description
  evalResponse({ type: "undefined" }, {
    exceptionDetails: { text: "Uncaught", exception: { description: "TypeError: boom" } },
  })
  assert.deepEqual(await cdp.evaluate(id, "x"), { value: undefined, exception: "TypeError: boom" })
  evalResponse({ type: "undefined" }, { exceptionDetails: { text: "Uncaught text" } })
  assert.deepEqual(await cdp.evaluate(id, "x"), { value: undefined, exception: "Uncaught text" })
  evalResponse({ type: "undefined" }, { exceptionDetails: {} })
  assert.equal((await cdp.evaluate(id, "x")).exception, "Unknown error while running JavaScript.")
})

test("screenshot: sucesso, fallback fromSurface, grupo colapsado e erro", async () => {
  const id = tabId()
  let surfaces: boolean[] = []
  state.debuggerResponses.set("Page.captureScreenshot", (params: any) => {
    surfaces.push(params.fromSurface)
    return { data: "BASE64" }
  })
  assert.equal(await cdp.screenshot(id), "BASE64")
  assert.deepEqual(surfaces, [true])

  const id2 = tabId()
  let attempts = 0
  state.debuggerResponses.set("Page.captureScreenshot", (params: any) => {
    attempts += 1
    if (params.fromSurface) throw new Error("surface unavailable")
    return { data: "FALLBACK" }
  })
  assert.equal(await cdp.screenshot(id2), "FALLBACK")
  assert.equal(attempts, 2)

  // sem data nas duas tentativas => noImage
  const id3 = tabId()
  state.debuggerResponses.set("Page.captureScreenshot", {})
  await assert.rejects(() => cdp.screenshot(id3), /Chrome did not return the image/)

  // todas falham
  const id4 = tabId()
  state.debuggerResponses.set("Page.captureScreenshot", () => {
    throw new Error("nope")
  })
  await assert.rejects(() => cdp.screenshot(id4), /nope/)

  // grupo colapsado é expandido, com clip
  const id5 = tabId()
  state.addGroup({ id: 55, collapsed: true, title: "pi" })
  state.addTab({ id: id5, groupId: 55 })
  state.debuggerResponses.set("Page.captureScreenshot", { data: "CLIPPED" })
  assert.equal(
    await cdp.screenshot(id5, { clip: { x: 1, y: 2, width: 3, height: 4 } }),
    "CLIPPED",
  )
  assert.ok(state.calls.tabGroupsUpdate.some((call) => call.groupId === 55 && call.props.collapsed === false))

  // grupo já expandido, group get falha, e aba fora de grupo
  const id6 = tabId()
  state.addGroup({ id: 56, collapsed: false })
  state.addTab({ id: id6, groupId: 56 })
  await cdp.screenshot(id6)
  const id7 = tabId()
  state.addTab({ id: id7, groupId: 57 }) // grupo inexistente
  await cdp.screenshot(id7)
  const id8 = tabId()
  state.addTab({ id: id8, groupId: -1 })
  await cdp.screenshot(id8)
  const id9 = tabId()
  // aba inexistente -> tabs.get rejeita e é ignorado
  await cdp.screenshot(id9)
})

test("input: mouse, key, wheel e text", async () => {
  const id = tabId()
  await cdp.mouse(id, "mousePressed", 10, 20)
  await cdp.mouse(id, "mouseReleased", 10, 20, { button: "right", clickCount: 2, modifiers: 4 })
  const mouseCalls = state.calls.debuggerSendCommand.filter(
    (call) => call.method === "Input.dispatchMouseEvent",
  )
  assert.equal(mouseCalls[0].params.button, "left")
  assert.equal(mouseCalls[0].params.clickCount, 1)
  assert.equal(mouseCalls[1].params.button, "right")
  assert.equal(mouseCalls[1].params.clickCount, 2)
  assert.equal(mouseCalls[1].params.modifiers, 4)

  await cdp.key(id, "keyDown", "a")
  await cdp.key(id, "keyUp", "Enter", { code: "Enter", windowsVirtualKeyCode: 13, modifiers: 8, text: "\n" })
  const keyCalls = state.calls.debuggerSendCommand.filter(
    (call) => call.method === "Input.dispatchKeyEvent",
  )
  assert.equal(keyCalls[0].params.code, "a")
  assert.equal(keyCalls[1].params.code, "Enter")
  assert.equal(keyCalls[1].params.text, "\n")

  await cdp.wheel(id, 5, 6, 0, 120)
  const wheelCall = state.calls.debuggerSendCommand.find((call) => call.params?.type === "mouseWheel")
  assert.equal(wheelCall.params.deltaY, 120)

  await cdp.text(id, "hello")
  const textCall = state.calls.debuggerSendCommand.find((call) => call.method === "Input.insertText")
  assert.equal(textCall.params.text, "hello")
})

test("console/network: eventos, formatação, limites e clears", async () => {
  const id = tabId()
  const emit = (method: string, params: any) =>
    state.events.debuggerEvent.emit({ tabId: id }, method, params)

  // source sem tabId é ignorado
  state.events.debuggerEvent.emit({}, "Runtime.consoleAPICalled", { args: [] })

  emit("Runtime.consoleAPICalled", {
    type: "log",
    timestamp: 123,
    args: [
      { value: "texto" },
      { value: 42 },
      { type: "undefined" },
      { type: "object", subtype: "null" },
      { preview: { description: "Array(2)", properties: [{ name: "0", value: "1" }, { name: "1", type: "string" }] } },
      { type: "object", description: "Object" },
      { type: "symbol", description: "Symbol(x)" },
    ],
  })
  let messages = cdp.consoleMessages(id)
  assert.equal(messages.length, 1)
  assert.equal(messages[0].type, "log")
  assert.equal(messages[0].timestamp, 123)
  assert.equal(
    messages[0].text,
    'texto 42 undefined null Array(2) {0: 1, 1: string} Object Symbol(x)',
  )
  assert.equal(messages[0].domain, "")

  // defaults de consoleAPICalled
  emit("Runtime.consoleAPICalled", {})
  messages = cdp.consoleMessages(id)
  assert.equal(messages[1].type, "log")
  assert.equal(messages[1].text, "")

  // exceptionThrown com e sem details
  emit("Runtime.exceptionThrown", {
    exceptionDetails: { exception: { description: "Error: boom" }, url: "https://e.com", lineNumber: 3 },
  })
  emit("Runtime.exceptionThrown", { exceptionDetails: { text: "Uncaught" } })
  emit("Runtime.exceptionThrown", {})
  messages = cdp.consoleMessages(id)
  assert.equal(messages[2].type, "exception")
  assert.equal(messages[2].text, "Error: boom")
  assert.equal(messages[2].url, "https://e.com")
  assert.equal(messages[2].lineNumber, 3)
  assert.equal(messages[3].text, "Uncaught")
  assert.equal(messages[4].text, "Exception")

  // Log.entryAdded: error, warning, log, sem entry
  const countBeforeLog = cdp.consoleMessages(id).length
  emit("Log.entryAdded", { entry: { level: "error", text: "err", url: "u", lineNumber: 1, timestamp: 5 } })
  emit("Log.entryAdded", { entry: { level: "warning", text: "warn" } })
  emit("Log.entryAdded", { entry: { level: "info", text: "info" } })
  emit("Log.entryAdded", {})
  messages = cdp.consoleMessages(id)
  assert.equal(cdp.consoleMessages(id).length, countBeforeLog + 3)
  assert.equal(messages[countBeforeLog].type, "error")
  assert.equal(messages[countBeforeLog + 1].type, "warning")
  assert.equal(messages[countBeforeLog + 2].type, "log")

  // dialog opening: registra e manda handleJavaScriptDialog
  emit("Page.javascriptDialogOpening", { type: "confirm", message: "Sure?" })
  emit("Page.javascriptDialogOpening", {})
  const dialogMessages = cdp.consoleMessages(id).filter((entry) => entry.type === "dialog")
  assert.equal(dialogMessages.length, 2)
  assert.equal(dialogMessages[0].text, "[confirm] Sure?")
  assert.equal(dialogMessages[1].text, "[alert] ")
  const handleCalls = state.calls.debuggerSendCommand.filter(
    (call) => call.method === "Page.handleJavaScriptDialog",
  )
  assert.ok(handleCalls.length >= 1)
  assert.equal(handleCalls.at(-1).params.accept, false)

  cdp.clearConsole(id)
  cdp.clearNetwork(id)

  // frameStartedLoading reseta captura quando main frame ou ainda desconhecido
  emit("Page.frameNavigated", { frame: { id: "main-1", url: "https://a.example/x", loaderId: "L1" } })
  emit("Runtime.consoleAPICalled", { type: "log", args: [{ value: "keep?" }] })
  emit("Page.frameStartedLoading", { frameId: "other-frame" })
  assert.equal(cdp.consoleMessages(id).length, 1)
  emit("Page.frameStartedLoading", { frameId: "main-1" })
  assert.equal(cdp.consoleMessages(id).length, 0)

  // frameNavigated: child frame ignorado; main atualiza domínio e reseta foco
  emit("Page.frameNavigated", { frame: { id: "child", parentId: "main-1", url: "https://child.example" } })
  emit("Runtime.consoleAPICalled", { type: "log", args: [{ value: "dom" }] })
  assert.equal(cdp.consoleMessages(id)[0].domain, "a.example")
  emit("Page.frameNavigated", { frame: { id: "main-2", url: "not a url", loaderId: "L2" } })
  emit("Runtime.consoleAPICalled", { type: "log", args: [{ value: "dom2" }] })
  assert.equal(cdp.consoleMessages(id)[1].domain, "a.example")
  emit("Page.frameNavigated", { frame: { parentId: "x" } })
  emit("Page.frameNavigated", {})

  // Network requestWillBeSent novo, redirect, response e failed
  emit("Network.requestWillBeSent", {
    requestId: "req-1",
    request: {
      url: "https://api.example/data",
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Num": 1 },
    },
  })
  emit("Network.responseReceived", {
    requestId: "req-1",
    response: { status: 201, headers: { "content-type": "application/json", bad: 3 } },
  })
  let requests = cdp.networkRequests(id)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].status, 201)
  assert.equal(requests[0].method, "POST")
  assert.equal(requests[0].domain, "api.example")
  assert.equal(requests[0].requestHeaders?.["content-type"], "application/json")
  assert.equal(requests[0].requestHeaders?.["x-num"], undefined)
  assert.equal(requests[0].responseHeaders?.["content-type"], "application/json")

  // redirect reutiliza requestId
  emit("Network.requestWillBeSent", {
    requestId: "req-1",
    request: { url: "https://other.example/final", method: "PUT", headers: {} },
    redirectResponse: { status: 302, headers: { Location: "https://other.example/final" } },
  })
  requests = cdp.networkRequests(id)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, "https://other.example/final")
  assert.equal(requests[0].method, "PUT")
  assert.equal(requests[0].status, 302)
  assert.equal(requests[0].requestHeaders, undefined)
  assert.equal(requests[0].responseHeaders?.location, "https://other.example/final")

  // failed
  emit("Network.loadingFailed", { requestId: "req-1", errorText: "net::ERR_FAILED" })
  assert.equal(cdp.networkRequests(id)[0].failed, "net::ERR_FAILED")
  emit("Network.loadingFailed", { requestId: "req-1" })
  assert.equal(cdp.networkRequests(id)[0].failed, "failed")

  // response/failed para request desconhecido e sem response status
  emit("Network.responseReceived", { requestId: "missing", response: {} })
  emit("Network.loadingFailed", { requestId: "missing" })
  emit("Network.requestWillBeSent", { requestId: "req-2", request: {} })
  emit("Network.responseReceived", { requestId: "req-2", response: {} })
  requests = cdp.networkRequests(id)
  assert.equal(requests[1].method, "GET")
  assert.equal(requests[1].url, "")

  // headers com mais de 40 itens para exercitar o limite
  const many: Record<string, string> = {}
  for (let i = 0; i < 45; i += 1) many[`h${i}`] = String(i)
  emit("Network.requestWillBeSent", { requestId: "req-many", request: { url: "https://many.example", headers: many } })
  const manyEntry = cdp.networkRequests(id).at(-1)!
  assert.equal(Object.keys(manyEntry.requestHeaders ?? {}).length, 40)

  // max network 500: adiciona 505 novas e verifica que fica limitado
  for (let i = 0; i < 508; i += 1) {
    emit("Network.requestWillBeSent", { requestId: `bulk-${i}`, request: { url: `https://bulk.example/${i}` } })
  }
  assert.equal(cdp.networkRequests(id).length, 500)

  // max console 500
  for (let i = 0; i < 505; i += 1) {
    emit("Runtime.consoleAPICalled", { type: "log", args: [{ value: `m${i}` }] })
  }
  assert.equal(cdp.consoleMessages(id).length, 500)

  cdp.clearConsole(id)
  assert.equal(cdp.consoleMessages(id).length, 0)
  cdp.clearNetwork(id)
  assert.equal(cdp.networkRequests(id).length, 0)

  emit("Runtime.consoleAPICalled", { type: "log", args: [{ value: "x" }] })
  emit("Network.requestWillBeSent", { requestId: "z", request: { url: "https://z.example" } })
  cdp.clearCapture(id)
  assert.equal(cdp.consoleMessages(id).length, 0)
  assert.equal(cdp.networkRequests(id).length, 0)
})

test("listeners onDetach e onRemoved resetam estado", async () => {
  const id = tabId()
  await cdp.enablePage(id)
  await cdp.enableRuntime(id)
  await cdp.enableNetwork(id)
  state.events.debuggerDetach.emit({ tabId: id })
  // após detach, enable* precisa reenviar comandos
  const before = state.calls.debuggerSendCommand.filter((call) => call.method === "Page.enable").length
  await cdp.enablePage(id)
  const after = state.calls.debuggerSendCommand.filter((call) => call.method === "Page.enable").length
  assert.equal(after, before + 1)

  // source sem tabId é ignorado
  state.events.debuggerDetach.emit({})

  // onRemoved apaga o estado da aba: console começa vazio e attached é falso
  const id2 = tabId()
  await cdp.attach(id2)
  state.events.debuggerEvent.emit({ tabId: id2 }, "Runtime.consoleAPICalled", {
    type: "log",
    args: [{ value: "antes" }],
  })
  state.events.tabRemoved.emit(id2, {})
  assert.equal(cdp.consoleMessages(id2).length, 0)
  const attachBefore = state.calls.debuggerAttach.length
  await cdp.command(id2, "Runtime.enable")
  assert.ok(state.calls.debuggerAttach.length > attachBefore)
})
