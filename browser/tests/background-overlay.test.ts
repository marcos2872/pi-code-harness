import test, { beforeEach } from "node:test"
import assert from "node:assert/strict"
import { installChrome } from "./helpers-chrome"

const state = installChrome()
const { labelFor, showStatus, idleStatus, moveCursor, hideOverlay } = await import(
  "../src/background/overlay"
)

beforeEach(() => {
  state.reset()
  ;(globalThis as any).window = undefined
})

test("labelFor: todas as ações de computer", () => {
  const cases: Array<[string, string]> = [
    ["click", "Clicando na página"],
    ["hover", "Movendo o mouse"],
    ["type", "Digitando"],
    ["key", "Pressionando tecla"],
    ["scroll", "Rolando a página"],
    ["screenshot", "Capturando a tela"],
    ["zoom", "Capturando uma região"],
    ["wait", "Aguardando"],
    ["desconhecida", "Interagindo com a página"],
  ]
  for (const [action, expected] of cases) {
    assert.equal(labelFor("computer", { action }), expected)
  }
  assert.equal(labelFor("computer", {}), "Interagindo com a página")
  assert.equal(labelFor("computer", { action: 123 }), "Interagindo com a página")
})

test("labelFor: navigate com host, sem protocolo, inválido e direção", () => {
  assert.equal(labelFor("navigate", { url: "https://example.com/path" }), "Abrindo example.com")
  assert.equal(labelFor("navigate", { url: "example.com/a" }), "Abrindo example.com")
  assert.equal(labelFor("navigate", { url: "http://[broken" }), "Voltando no histórico")
  assert.equal(labelFor("navigate", { url: "http://[broken", direction: "forward" }), "Avançando no histórico")
  assert.equal(labelFor("navigate", { direction: "forward" }), "Avançando no histórico")
  assert.equal(labelFor("navigate", {}), "Voltando no histórico")
  assert.equal(labelFor("navigate", { url: 42, direction: "back" }), "Voltando no histórico")
  assert.equal(labelFor("navigate", { url: "" }), "Voltando no histórico")
})

test("labelFor: mapa de tools e fallback", () => {
  const expected: Record<string, string> = {
    tabs_context: "Olhando as abas",
    tabs_create: "Abrindo uma aba",
    tabs_attach: "Anexando a aba ao agente",
    tabs_close: "Fechando a aba",
    read_page: "Lendo a página",
    find: "Procurando na página",
    get_page_text: "Lendo o texto da página",
    form_input: "Preenchendo o formulário",
    javascript_tool: "Executando JavaScript",
    read_console_messages: "Lendo o console",
    read_network_requests: "Lendo as requisições",
    resize_window: "Redimensionando a janela",
    update_plan: "Preparando o plano",
    upload_image: "Enviando arquivo",
    gif_creator: "Gravando GIF",
    browser_batch: "Executando ações",
    batch: "Executando ações",
  }
  for (const [tool, label] of Object.entries(expected)) {
    assert.equal(labelFor(tool, {}), label)
  }
  assert.equal(labelFor("qualquer_outra", {}), "Trabalhando na aba")
})

test("showStatus e idleStatus: chamam overlay com args e suportam erro/ausência", async () => {
  const calls: any[] = []
  const seen: any[] = []
  const fakeWindow = {
    __piOverlay: {
      status: (...args: any[]) => calls.push(["status", ...args]),
      move: (...args: any[]) => calls.push(["move", ...args]),
      hide: (...args: any[]) => calls.push(["hide", ...args]),
    },
  }
  ;(globalThis as any).window = fakeWindow
  state.impl.executeScript = (injection: any) => {
    seen.push(injection)
    injection.func(...(injection.args ?? []))
    return []
  }

  await showStatus(11, "Lendo")
  await idleStatus(11, "Lendo")
  assert.deepEqual(calls, [
    ["status", "Lendo", true],
    ["status", "Lendo", false],
  ])
  assert.deepEqual(seen[0], {
    target: { tabId: 11, frameIds: [0] },
    func: seen[0].func,
    args: ["Lendo"],
  })

  // sem overlay no window: optional chaining não lança
  ;(globalThis as any).window = {}
  await showStatus(12, "x")
  await idleStatus(12, "x")

  // executeScript falhando é engolido
  state.impl.executeScript = async () => {
    throw new Error("não injetável")
  }
  await showStatus(13, "x")
  await idleStatus(13, "x")
})

test("moveCursor: args, click, nunca ativa a aba e engole erro", async () => {
  const calls: any[] = []
  const injections: any[] = []
  ;(globalThis as any).window = {
    __piOverlay: {
      move: (...args: any[]) => calls.push(args),
    },
  }
  state.impl.executeScript = (injection: any) => {
    injections.push(injection)
    injection.func(...(injection.args ?? []))
    return []
  }

  await moveCursor(21, 100, 200)
  await moveCursor(21, 10, 20, true)
  assert.deepEqual(calls, [
    [100, 200, false],
    [10, 20, true],
  ])
  assert.equal(injections.length, 2)
  assert.deepEqual(injections[0].target, { tabId: 21, frameIds: [0] })
  assert.deepEqual(injections[0].args, [100, 200, false])
  // política: nunca chamar tabs.update/active
  assert.equal(state.calls.tabsUpdate.length, 0)

  // sem overlay e com erro
  ;(globalThis as any).window = {}
  await moveCursor(22, 1, 2)
  state.impl.executeScript = async () => {
    throw new Error("falhou")
  }
  await moveCursor(23, 1, 2, true)
})

test("hideOverlay: chama hide, lida com ausência e erro", async () => {
  let hidden = 0
  ;(globalThis as any).window = {
    __piOverlay: {
      hide: () => {
        hidden += 1
      },
    },
  }
  state.impl.executeScript = (injection: any) => {
    injection.func(...(injection.args ?? []))
    return []
  }
  await hideOverlay(31)
  assert.equal(hidden, 1)

  ;(globalThis as any).window = {}
  await hideOverlay(32)

  state.impl.executeScript = async () => {
    throw new Error("sem permissão")
  }
  await hideOverlay(33)
})
