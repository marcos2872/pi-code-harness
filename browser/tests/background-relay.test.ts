import test, { afterEach, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { installChrome, settle } from "./helpers-chrome"
import { installFakeWebSocket, type WebSocketManager } from "./helpers-ws"

// evita timers pendentes segurarem o processo de teste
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
const wsManager: WebSocketManager = installFakeWebSocket()
const { RelayClient } = await import("../src/background/relay")

type Route = Error | { ok?: boolean; status?: number; body?: any } | any

function mockFetch(routes: Record<number, Route>) {
  const calls: string[] = []
  ;(globalThis as any).fetch = async (url: any) => {
    const text = String(url)
    calls.push(text)
    const port = Number(new URL(text).port)
    const route = routes[port]
    if (route instanceof Error) throw route
    if (route === undefined) {
      return { ok: false, status: 404, json: async () => ({}) }
    }
    const isMeta = route && typeof route === "object" && ("ok" in route || "body" in route || "status" in route)
    const ok = isMeta ? (route.ok ?? true) : true
    const status = isMeta ? (route.status ?? (ok ? 200 : 500)) : 200
    const body = isMeta ? route.body : route
    return {
      ok,
      status,
      json: async () => body,
    }
  }
  return calls
}

function makeRelay(overrides: any = {}) {
  const events = {
    tools: [] as any[],
    cancels: [] as string[],
    states: [] as any[],
    ready: [] as any[],
  }
  const relay = new RelayClient({
    onTool: (request) => events.tools.push(request),
    onCancel: (id) => events.cancels.push(id),
    onState: (s) => events.states.push(s),
    onReady: (info) => events.ready.push(info),
    ...overrides,
  })
  active.push(relay)
  return { relay, events }
}

const active: any[] = []

beforeEach(() => {
  state.reset()
  wsManager.reset()
  mockFetch({})
})

afterEach(() => {
  for (const relay of active.splice(0)) {
    const internal = relay as any
    try {
      if (internal.socket && internal.socket.readyState === 0) internal.socket.open()
      internal.close()
    } catch {
      // ignore
    }
  }
})

async function connected(relay: any, wsManagerLocal = wsManager, routes?: Record<number, Route>) {
  if (routes) mockFetch(routes)
  void relay.connect()
  await settle()
  const ws = wsManagerLocal.last()
  ws.open()
  ws.message(JSON.stringify({ type: "ready", home: "/home/user" }))
  return ws
}

test("resolveRelayEndpoint: escolhe maior versão, empate pela porta maior, workspace", async () => {
  const calls = mockFetch({
    8809: { body: { connected: false, version: 1, workspace: "/old" } },
    8810: { body: { connected: true, version: 3, workspace: "/ws-8810" } },
    8811: { body: { connected: true, version: 3, workspace: "/ws-8811" } },
    8812: new Error("connection refused"),
  })
  const { relay, events } = makeRelay()
  await relay.connect()
  assert.equal(calls.length, 4)
  assert.equal(wsManager.instances.length, 1)
  const ws = wsManager.last()
  assert.equal(ws.url, "ws://127.0.0.1:8811")
  assert.equal(relay.current.connected, false)
  assert.equal(relay.current.url, "ws://127.0.0.1:8811")
  ws.open()
  assert.equal(events.ready[0].workspace, "/ws-8811")
  assert.equal(ws.messages()[0].type, "hello")
  assert.equal(ws.messages()[0].extensionId, "test-extension-id")
})

test("resolveRelayEndpoint: ignora respostas inválidas e cai para RELAY_URL", async () => {
  mockFetch({
    8809: { ok: false, status: 500, body: { connected: true, version: 9 } },
    8810: { body: null },
    8811: { body: { version: 4 } },
    8812: { body: "texto" },
  })
  const { relay } = makeRelay()
  await relay.connect()
  assert.equal(wsManager.last().url, "ws://127.0.0.1:8809")
  assert.equal(relay.current.url, "ws://127.0.0.1:8809")
})

test("connect: guarda de conexão existente, concorrência e force", async () => {
  mockFetch({ 8809: { body: { connected: true, version: 1 } } })
  const { relay } = makeRelay()
  const p1 = relay.connect()
  const p2 = relay.connect()
  await Promise.all([p1, p2])
  await settle()
  assert.equal(wsManager.instances.length, 1)
  const ws1 = wsManager.last()

  await relay.connect()
  assert.equal(wsManager.instances.length, 1)
  ws1.open()
  await relay.connect()
  assert.equal(wsManager.instances.length, 1)

  await relay.connect(true)
  await settle()
  assert.equal(wsManager.instances.length, 2)
  assert.equal(ws1.readyState, 3)
})

test("connect: erro no construtor chama fail e agenda reconexão", async () => {
  mockFetch({ 8809: { body: { connected: true, version: 1 } } })
  wsManager.throwOnConstruct = new Error("no socket")
  const { relay, events } = makeRelay()
  await relay.connect()
  assert.equal(relay.current.connected, false)
  assert.equal(relay.current.reason, "missing_plugin")
  assert.equal(relay.current.lastError, "no socket")
  assert.ok(events.states.length >= 2)
})

test("handshake, mensagens, ping/pong, cancel e tool_request", async () => {
  mockFetch({ 8809: { body: { connected: true, version: 1, workspace: "/proj" } } })
  const { relay, events } = makeRelay()
  const ws = await connected(relay)
  // conectado
  assert.equal(relay.current.connected, true)
  assert.equal(relay.current.url, "ws://127.0.0.1:8809")
  assert.ok(events.ready.some((info) => info.workspace === "/proj"))
  assert.ok(events.ready.some((info) => info.home === "/home/user"))

  // mensagens inválidas ignoradas
  ws.message("not json")
  ws.message(new Uint8Array([1, 2]))
  ws.message(JSON.stringify({ type: "desconhecido" }))

  ws.message(JSON.stringify({ type: "ping" }))
  assert.deepEqual(ws.messages().at(-1), { type: "pong" })

  ws.message(JSON.stringify({ type: "cancel", id: "req-1" }))
  assert.deepEqual(events.cancels, ["req-1"])

  const toolReq = { type: "tool_request", id: "r1", tool: "tabs_context", args: {} }
  ws.message(JSON.stringify(toolReq))
  assert.deepEqual(events.tools, [toolReq])
})

test("ensureAgent: sucesso, erro, erro padrão, sem conexão e falha no envio", async () => {
  const { relay } = makeRelay()
  await assert.rejects(() => relay.ensureAgent(), /not connected/i)

  const ws = await connected(relay)
  const p1 = relay.ensureAgent()
  const sent1 = ws.messages().at(-1)
  assert.equal(sent1.type, "ensure_agent")
  ws.message(JSON.stringify({ type: "ensure_agent_result", id: sent1.id, ok: true, path: "/agent.md" }))
  assert.deepEqual(await p1, { path: "/agent.md" })

  const p2 = relay.ensureAgent()
  const sent2 = ws.messages().at(-1)
  ws.message(JSON.stringify({ type: "ensure_agent_result", id: sent2.id, ok: false, error: "boom" }))
  await assert.rejects(() => p2, /boom/)

  const p3 = relay.ensureAgent()
  const sent3 = ws.messages().at(-1)
  ws.message(JSON.stringify({ type: "ensure_agent_result", id: sent3.id, ok: false }))
  await assert.rejects(() => p3, /did not write the agent/i)

  // id desconhecido é ignorado
  ws.message(JSON.stringify({ type: "ensure_agent_result", id: "missing", ok: true }))

  // falha no envio
  const originalSend = ws.send.bind(ws)
  ws.throwOnSend = true
  await assert.rejects(() => relay.ensureAgent(), /Falha ao enviar|Failed to send|send/i)
  ws.throwOnSend = false
  ws.send = originalSend
})

test("send: sem socket, connecting, aberto e com exceção", async () => {
  const { relay } = makeRelay()
  assert.equal(relay.send({ type: "pong" }), false)

  mockFetch({ 8809: { body: { connected: true, version: 1 } } })
  void relay.connect()
  await settle()
  const ws = wsManager.last()
  assert.equal(relay.send({ type: "pong" }), false)
  ws.open()
  assert.equal(relay.send({ type: "pong" }), true)
  ws.throwOnSend = true
  assert.equal(relay.send({ type: "pong" }), false)
})

test("close: códigos 4000, 1008, 1006 e reason customizado", async () => {
  {
    const { relay } = makeRelay()
    const ws = await connected(relay)
    ws.serverClose(4000, "silent")
    assert.equal(relay.current.connected, false)
    assert.equal(relay.current.reason, "silent")
    assert.equal(relay.current.lastError, "The plugin stopped responding.")
    ;(relay as any).close()
  }
  {
    const { relay } = makeRelay()
    const ws = await connected(relay)
    ws.serverClose(1008, "extension id mismatch")
    assert.equal(relay.current.reason, "rejected")
    assert.equal(relay.current.lastError, "extension id mismatch")
    ;(relay as any).close()
  }
  {
    const { relay } = makeRelay()
    const ws = await connected(relay)
    ws.serverClose(1006, "")
    assert.equal(relay.current.reason, "closed")
    assert.equal(relay.current.lastError, "Connection closed (1006).")
    ;(relay as any).close()
  }
  {
    const { relay } = makeRelay()
    const ws = await connected(relay)
    ws.serverClose(1001, "going away")
    assert.equal(relay.current.reason, "closed")
    assert.equal(relay.current.lastError, "going away")
  }
})

test("close: rejeita ensureAgent pendente e ignora eventos de socket antigo", async () => {
  const { relay } = makeRelay()
  const ws = await connected(relay)
  const pending = relay.ensureAgent()
  ws.serverClose(1000, "bye")
  await assert.rejects(() => pending, /disconnected before installing|disconnected/i)
  ;(relay as any).close()

  const { relay: relay2 } = makeRelay()
  const wsA = await connected(relay2)
  void relay2.connect(true)
  await settle()
  const wsB = wsManager.last()
  assert.notEqual(wsA, wsB)
  // eventos do socket antigo não mudam o estado atual
  const stateBefore = relay2.current
  wsA.emit("close", { code: 4000, reason: "old" })
  wsA.emit("error", {})
  assert.equal(relay2.current, stateBefore)
  wsB.open()
  wsB.error()
  assert.equal(relay2.current.reason, "missing_plugin")
  assert.equal(relay2.current.lastError, "OpenCode plugin not found.")
})

test("error: evento de erro marca plugin ausente", async () => {
  const { relay } = makeRelay()
  const ws = await connected(relay)
  ws.error()
  assert.equal(relay.current.connected, false)
  assert.equal(relay.current.reason, "missing_plugin")
  assert.equal(relay.current.lastError, "OpenCode plugin not found.")
})

test("ensureAgent: timeout de 5s", async (t) => {
  const { relay } = makeRelay()
  const ws = await connected(relay)
  void ws
  t.mock.timers.enable({ apis: ["setTimeout"] })
  try {
    const pending = relay.ensureAgent()
    const rejection = assert.rejects(() => pending, /did not respond/i)
    t.mock.timers.tick(5_000)
    await rejection
  } finally {
    t.mock.timers.reset()
  }
})

test("connectTimer: fecha socket que não abriu em 5s", async (t) => {
  mockFetch({ 8809: { body: { connected: true, version: 1 } } })
  t.mock.timers.enable({ apis: ["setTimeout"] })
  let relay: any
  try {
    relay = makeRelay().relay
    await relay.connect()
    const ws = wsManager.last()
    assert.ok(ws)
    assert.equal(ws.readyState, 0)
    t.mock.timers.tick(5_000)
    assert.equal(ws.readyState, 3)
    assert.equal(relay.current.connected, false)
  } finally {
    ;(relay as any)?.close?.()
    t.mock.timers.reset()
  }
})

test("watchdog: só age após ping, fecha por silêncio e não fecha com tráfego recente", async (t) => {
  mockFetch({ 8809: { body: { connected: true, version: 1 } } })
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] })
  let relay: any
  try {
    relay = makeRelay().relay
    await relay.connect()
    const ws = wsManager.last()
    ws.open()
    ws.message(JSON.stringify({ type: "ready" }))
    // ainda sem ping: watchdog não age
    t.mock.timers.tick(10_000)
    assert.equal(relay.current.connected, true)

    // arma liveness com ping
    ws.message(JSON.stringify({ type: "ping" }))
    assert.deepEqual(ws.messages().at(-1), { type: "pong" })
    // lastSeen recente: não fecha
    t.mock.timers.tick(10_000)
    assert.equal(relay.current.connected, true)

    // simula silêncio > 45s
    relay.state.lastSeenAt = Date.now() - 50_000
    t.mock.timers.tick(10_000)
    assert.equal(relay.current.connected, false)
    assert.equal(relay.current.reason, "silent")
    assert.equal(relay.current.lastError, "The plugin stopped responding.")
  } finally {
    relay?.close?.()
    t.mock.timers.reset()
  }
})

test("schedule: reconecta após fechamento e respeita guarda de timer existente", async (t) => {
  mockFetch({ 8809: { body: { connected: true, version: 1 } } })
  const { relay } = makeRelay()
  const ws = await connected(relay)
  assert.equal(wsManager.instances.length, 1)
  t.mock.timers.enable({ apis: ["setTimeout"] })
  try {
    ws.serverClose(1000, "bye")
    const timer = (relay as any).reconnectTimer
    assert.ok(timer)
    // chamada duplicada de schedule não cria outro timer
    ;(relay as any).schedule()
    assert.equal((relay as any).reconnectTimer, timer)
    t.mock.timers.tick(1_600)
    await settle()
    assert.equal((relay as any).reconnectTimer, null)
    assert.equal(wsManager.instances.length, 2)
  } finally {
    ;(relay as any).close()
    t.mock.timers.reset()
  }
})
