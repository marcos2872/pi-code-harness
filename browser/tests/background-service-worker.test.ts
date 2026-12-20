import test from "node:test"
import assert from "node:assert/strict"
import { installChrome, settle, waitFor } from "./helpers-chrome"
import { installFakeWebSocket } from "./helpers-ws"

const realSetTimeout = globalThis.setTimeout
const realSetInterval = globalThis.setInterval
;(globalThis as any).setTimeout = (...args: any[]) => {
  const handle = (realSetTimeout as any)(...args)
  handle?.unref?.()
  return handle
}
;(globalThis as any).setInterval = (...args: any[]) => {
  const handle = (realSetInterval as any)(...args)
  handle?.unref?.()
  return handle
}

const state = installChrome()
const wsManager = installFakeWebSocket()

// seed de sessão antes do módulo inicializar (TabGroups.load(true) no cleanup)
state.addGroup({ id: 10, title: "pi · Sessão", collapsed: false, windowId: 1 })
state.addTab({
  id: 500,
  groupId: 10,
  windowId: 1,
  url: "https://example.com/page",
  title: "Example",
  active: true,
  status: "complete",
})
state.storage.tabGroups = [{ sessionID: "sess", groupId: 10, mainTabId: 500 }]

;(globalThis as any).fetch = async (url: any) => {
  const text = String(url)
  if (text.endsWith("/health")) {
    return {
      ok: true,
      status: 200,
      json: async () => ({ connected: true, version: 1, workspace: "/ws" }),
    }
  }
  throw new Error(`fetch inesperado: ${text}`)
}

await import("../src/background/service-worker")
await waitFor(() => wsManager.instances.length >= 1)
const ws = wsManager.last()
ws.open()
ws.message(JSON.stringify({ type: "ready", home: "/home" }))
await settle()

function sentMessages(): any[] {
  return ws.messages()
}

async function waitForSent(predicate: (message: any) => boolean, timeoutMs = 1500): Promise<any> {
  let found: any
  await waitFor(() => {
    found = sentMessages().find(predicate)
    return Boolean(found)
  }, timeoutMs)
  return found
}

function sendToolRequest(id: string, tool: string, args: Record<string, unknown> = {}, sessionID = "sess") {
  ws.message(JSON.stringify({ type: "tool_request", id, tool, args, sessionID }))
}

test("init: alarm keepalive, offscreen, storage carregado e hello do relay", async () => {
  assert.ok(state.calls.alarmsCreate.some((call) => call.name === "keepalive" && call.info.periodInMinutes === 0.5))
  assert.equal(state.offscreenDocument, true)
  assert.ok(state.calls.offscreenCreate.some((call) => call.url === "offscreen.html"))
  assert.ok(state.calls.offscreenCreate[0].reasons.includes("BLOBS"))
  assert.equal(wsManager.instances.length, 1)
  assert.equal(ws.url, "ws://127.0.0.1:8812")
  const hello = sentMessages().find((message) => message.type === "hello")
  assert.ok(hello)
  assert.equal(hello.v, 1)
  assert.equal(hello.extensionId, "test-extension-id")
  // storage preservado pelo cleanup (grupo conhecido não é removido)
  assert.deepEqual(state.storage.tabGroups, [{ sessionID: "sess", groupId: 10, mainTabId: 500 }])
})

test("alarm: ignora outros nomes e keepalive garante offscreen e connect", async () => {
  const alarmsBefore = state.calls.alarmsCreate.length
  state.events.alarm.emit({ name: "outro" })
  await settle(2)
  assert.equal(state.calls.alarmsCreate.length, alarmsBefore)

  state.events.alarm.emit({ name: "keepalive" })
  await settle(2)
  // já conectado e offscreen existente: não recria
  assert.equal(state.offscreenDocument, true)
  assert.equal(wsManager.instances.length, 1)
})

test("ensureOffscreen: cria quando ausente, tolera hasDocument e createDocument falhando", async () => {
  // ausente -> cria
  state.offscreenDocument = false
  const beforeCreate = state.calls.offscreenCreate.length
  state.events.alarm.emit({ name: "keepalive" })
  await settle(2)
  assert.equal(state.offscreenDocument, true)
  assert.equal(state.calls.offscreenCreate.length, beforeCreate + 1)

  // hasDocument lança -> ainda tenta createDocument
  state.offscreenDocument = false
  state.offscreenHasError = true
  const before2 = state.calls.offscreenCreate.length
  state.events.startup.emit()
  await settle(2)
  assert.equal(state.calls.offscreenCreate.length, before2 + 1)

  // createDocument lança (já criado/unsupported) -> engolido
  state.offscreenDocument = false
  state.offscreenHasError = true
  state.offscreenCreateError = new Error("Already created")
  const before3 = state.calls.offscreenCreate.length
  state.events.installed.emit({ reason: "install" })
  await settle(2)
  assert.equal(state.calls.offscreenCreate.length, before3 + 1)
  state.offscreenHasError = false
  state.offscreenCreateError = undefined
  state.offscreenDocument = true
})

test("runtime.onMessage: SW_KEEPALIVE, pi:stop, mensagem desconhecida e abort", async () => {
  const listener = state.events.message.listeners().at(-1)!
  let response: any
  assert.equal(
    listener({ type: "SW_KEEPALIVE" }, {}, (value: any) => {
      response = value
    }),
    undefined,
  )
  assert.deepEqual(response, { ok: true })

  // mensagem desconhecida não responde
  let unknownResponse: any = "unchanged"
  listener({ type: "???", foo: 1 }, {}, (value: any) => {
    unknownResponse = value
  })
  assert.equal(unknownResponse, "unchanged")

  // pi:stop sem nada rodando ainda responde ok
  response = undefined
  listener({ type: "pi:stop" }, {}, (value: any) => {
    response = value
  })
  assert.deepEqual(response, { ok: true })

  // pi:stop aborta tool em execução (computer wait)
  sendToolRequest("wait-stop", "computer", { action: "wait", duration: 5 })
  await waitForSent((message) => message.type === "progress" && message.id === "wait-stop" && message.phase === "starting")
  await settle(2)
  response = undefined
  listener({ type: "pi:stop" }, {}, (value: any) => {
    response = value
  })
  assert.deepEqual(response, { ok: true })
  const stopped = await waitForSent((message) => message.type === "tool_result" && message.id === "wait-stop")
  assert.equal(stopped.ok, false)
  assert.match(stopped.error, /interrupted/i)
})

test("tool_request: erro de tool desconhecida envia progress e tool_result", async () => {
  sendToolRequest("req-unknown", "nao_existe", {})
  const progress = await waitForSent(
    (message) => message.type === "progress" && message.id === "req-unknown" && message.phase === "starting",
  )
  assert.equal(progress.detail, "nao_existe")
  const result = await waitForSent((message) => message.type === "tool_result" && message.id === "req-unknown")
  assert.equal(result.ok, false)
  assert.match(result.error, /Unknown tool/)
})

test("tool_request: tabs_context com sucesso, status overlay e ícone de idle", async () => {
  const scriptBefore = state.calls.scripting.length
  sendToolRequest("req-ctx", "tabs_context", {})
  const result = await waitForSent((message) => message.type === "tool_result" && message.id === "req-ctx")
  assert.equal(result.ok, true)
  assert.match(result.content, /500/)
  assert.match(result.content, /example\.com/)
  const starting = sentMessages().find(
    (message) => message.type === "progress" && message.id === "req-ctx" && message.phase === "starting",
  )
  assert.equal(starting.detail, "tabs_context")
  // showStatus + idleStatus chamaram executeScript
  assert.ok(state.calls.scripting.length >= scriptBefore + 2)
  const statusCall = state.calls.scripting.at(-2)
  assert.equal(statusCall.target.tabId, 500)
  assert.deepEqual(statusCall.args, ["Olhando as abas"])
})

test("tool_request: aba explícita em args e cursor da tool computer", async () => {
  const scriptBefore = state.calls.scripting.length
  sendToolRequest("req-hover", "computer", { action: "hover", coordinate: [50, 60] })
  const result = await waitForSent((message) => message.type === "tool_result" && message.id === "req-hover")
  assert.equal(result.ok, true)
  assert.match(result.content, /Hovered/)
  // cursor chamou moveCursor -> executeScript com funcao de mover (args 50 60 false)
  const moved = state.calls.scripting
    .slice(scriptBefore)
    .find((call) => Array.isArray(call.args) && call.args[0] === 50 && call.args[1] === 60 && call.args[2] === false)
  assert.ok(moved)

  // tabId explícito no args tem prioridade
  sendToolRequest("req-explicit", "tabs_context", { tabId: 500 })
  const explicit = await waitForSent((message) => message.type === "tool_result" && message.id === "req-explicit")
  assert.equal(explicit.ok, true)
})

test("tool_request: gravação ativa captura frame em tools seguintes e para no stop", async () => {
  sendToolRequest("gif-start", "gif_creator", { action: "start" })
  const started = await waitForSent((message) => message.type === "tool_result" && message.id === "gif-start")
  assert.equal(started.ok, true)
  assert.match(started.content, /Recording started/)

  // tool seguinte (não gif_creator) captura frame adicional
  sendToolRequest("after-start", "tabs_context", {})
  const after = await waitForSent((message) => message.type === "tool_result" && message.id === "after-start")
  assert.equal(after.ok, true)

  sendToolRequest("gif-stop", "gif_creator", { action: "stop" })
  const stopped = await waitForSent((message) => message.type === "tool_result" && message.id === "gif-stop")
  assert.equal(stopped.ok, true)
  assert.match(stopped.content, /2 frame\(s\)/)
})

test("onCancel aborta execução em andamento e aborta item na fila antes de começar", async () => {
  // cancel durante sleep
  sendToolRequest("wait-cancel", "computer", { action: "wait", duration: 5 })
  await waitForSent(
    (message) => message.type === "progress" && message.id === "wait-cancel" && message.phase === "starting",
  )
  ws.message(JSON.stringify({ type: "cancel", id: "wait-cancel" }))
  const cancelled = await waitForSent((message) => message.type === "tool_result" && message.id === "wait-cancel")
  assert.equal(cancelled.ok, false)
  assert.match(cancelled.error, /interrupted/i)

  // cancel antes do enqueue rodar: aborta já na checagem inicial
  sendToolRequest("queued-cancel", "tabs_context", {})
  ws.message(JSON.stringify({ type: "cancel", id: "queued-cancel" }))
  const queued = await waitForSent((message) => message.type === "tool_result" && message.id === "queued-cancel")
  assert.equal(queued.ok, false)
  assert.match(queued.error, /interrupted/i)
  assert.equal(
    sentMessages().some((message) => message.type === "progress" && message.id === "queued-cancel"),
    false,
  )
})

test("onStartup e onInstalled disparam relay.connect e ensureOffscreen", async () => {
  state.offscreenDocument = false
  const before = state.calls.offscreenCreate.length
  state.events.startup.emit()
  await settle(2)
  assert.equal(state.calls.offscreenCreate.length, before + 1)

  state.offscreenDocument = false
  state.events.installed.emit({ reason: "update" })
  await settle(2)
  assert.equal(state.calls.offscreenCreate.length, before + 2)
})
