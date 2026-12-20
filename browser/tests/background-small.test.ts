import test, { beforeEach } from "node:test"
import assert from "node:assert/strict"
import { installChrome } from "./helpers-chrome"

const state = installChrome()
const { Permissions } = await import("../src/background/permissions")
const { shouldBringTabsToFront, activateTab } = await import("../src/background/focus")
const { waitForLoad } = await import("../src/background/wait")

beforeEach(() => {
  state.reset()
})

test("Permissions: init, check, hostOf e allowForSession", async () => {
  const permissions = new Permissions()
  assert.equal(await permissions.init(), undefined)
  assert.deepEqual(await permissions.check({ kind: "action" }, "s1"), {
    allowed: true,
    scope: "once",
  })
  assert.equal(permissions.hostOf("https://example.com/a/b"), "example.com")
  assert.equal(permissions.hostOf("not a url"), "")
  assert.equal(permissions.hostOf(undefined), "")
  assert.equal(permissions.allowForSession("s1", "example.com"), undefined)
})

test("focus: nunca traz abas para frente; activateTab só confirma aba ativa", async () => {
  assert.equal(await shouldBringTabsToFront(), false)

  assert.equal(await activateTab(999, "motivo"), false)

  state.addTab({ id: 10, active: false, url: "https://a.test" })
  assert.equal(await activateTab(10, "motivo"), false)
  // não chama tabs.update
  assert.equal(state.calls.tabsUpdate.length, 0)

  state.addTab({ id: 11, active: true, url: "https://b.test" })
  assert.equal(await activateTab(11, "motivo"), true)
  assert.equal(state.calls.tabsUpdate.length, 0)
})

test("waitForLoad: resolve imediato quando aba já está completa sem previousUrl", async () => {
  state.addTab({ id: 20, status: "complete", url: "https://a.test" })
  await waitForLoad(20, { timeoutMs: 100 })
  assert.equal(state.events.tabUpdated.listeners().filter((fn) => fn.name === "listener").length, 0)
})

test("waitForLoad: espera loading e complete quando URL ainda é a anterior", async () => {
  state.addTab({ id: 21, status: "complete", url: "https://old.test" })
  let done = false
  const pending = waitForLoad(21, { previousUrl: "https://old.test", timeoutMs: 500 }).then(() => {
    done = true
  })
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(done, false)

  // evento de outra aba é ignorado
  state.events.tabUpdated.emit(999, { status: "complete" }, {})
  // loading marca sawLoading
  state.events.tabUpdated.emit(21, { status: "loading" }, {})
  // status diferente de loading/complete é ignorado
  state.events.tabUpdated.emit(21, { status: "fiv" }, {})
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(done, false)
  // complete com aba ainda loading não finaliza
  state.addTab({ id: 22, status: "loading", url: "https://new.test" })
  // usa a aba 21, então atualiza o estado fake
  Object.assign(state.tabs.get(21)!, { status: "loading", url: "https://new.test" })
  state.events.tabUpdated.emit(21, { status: "complete" }, {})
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(done, false)
  Object.assign(state.tabs.get(21)!, { status: "complete", url: "https://new.test" })
  state.events.tabUpdated.emit(21, { status: "complete" }, {})
  await pending
  assert.equal(done, true)
})

test("waitForLoad: aba inicial em loading e depois complete", async () => {
  state.addTab({ id: 23, status: "loading", url: "https://load.test" })
  let done = false
  const pending = waitForLoad(23, { timeoutMs: 500 }).then(() => {
    done = true
  })
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(done, false)
  Object.assign(state.tabs.get(23)!, { status: "complete" })
  state.events.tabUpdated.emit(23, { status: "complete" }, {})
  await pending
  assert.equal(done, true)
})

test("waitForLoad: URL diferente da anterior completa imediatamente; erro em tabs.get resolve", async () => {
  state.addTab({ id: 24, status: "complete", url: "https://new.test" })
  await waitForLoad(24, { previousUrl: "https://old.test", timeoutMs: 100 })

  // get inicial falha -> resolve
  await waitForLoad(999, { timeoutMs: 100 })

  // status complete com URL ainda igual mas sem sawLoading não resolve até loading
  state.addTab({ id: 25, status: "complete", url: "https://same.test" })
  let done = false
  const pending = waitForLoad(25, { previousUrl: "https://same.test", timeoutMs: 500 }).then(() => {
    done = true
  })
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(done, false)
  // complete com get falhando -> finish
  state.tabs.delete(25)
  // remove status? listener get rejects -> finish
  state.events.tabUpdated.emit(25, { status: "complete" }, {})
  await pending
  assert.equal(done, true)
})

test("waitForLoad: timeout rejeita", async () => {
  state.addTab({ id: 26, status: "loading", url: "https://slow.test" })
  await assert.rejects(
    () => waitForLoad(26, { timeoutMs: 15 }),
    /Timed out waiting for the page to load/,
  )
})

test("waitForLoad: complete com url diferente e aba loading antes do get inicial", async () => {
  state.addTab({ id: 27, status: "loading", url: "https://x.test" })
  // evento complete chega, get retorna loading (não finaliza) -> próximo get complete finaliza
  let currentStatus = "loading"
  state.impl.tabsGet = async () => ({ id: 27, status: currentStatus, url: "https://x.test" })
  let done = false
  const pending = waitForLoad(27, { timeoutMs: 500 }).then(() => {
    done = true
  })
  await new Promise<void>((resolve) => setImmediate(resolve))
  state.events.tabUpdated.emit(27, { status: "complete" }, {})
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(done, false)
  currentStatus = "complete"
  state.events.tabUpdated.emit(27, { status: "complete" }, {})
  await pending
  assert.equal(done, true)
})
