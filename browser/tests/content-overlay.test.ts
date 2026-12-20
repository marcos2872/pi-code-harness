import test from "node:test"
import assert from "node:assert/strict"
import { setupDom } from "./helpers-dom"
import { createFakeChrome } from "./helpers-tools"

const dom = setupDom("<html><head></head><body></body></html>")
const chrome = createFakeChrome()
;(globalThis as any).chrome = chrome

const { installOverlay } = await import("../src/content/overlay")

const messages: any[] = []

function shutdown() {
  dom.document.getElementById("__pi-overlay")?.remove()
  delete dom.window.__piOverlay
  delete dom.window.__piA11y
  dom.document.visibilityState = "visible"
  messages.length = 0
  chrome.runtime.sendMessage = async (message: any) => {
    messages.push(message)
    return undefined
  }
}

function freshOverlay() {
  installOverlay()
  return dom.window.__piOverlay
}

function hostEl() {
  return dom.document.getElementById("__pi-overlay")
}

function shadow(selector: string) {
  const host = hostEl()
  assert.ok(host, "overlay host not mounted")
  const found = host.shadowRoot.querySelector(selector)
  assert.ok(found, `missing ${selector} in shadow root`)
  return found
}

test.beforeEach((t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  shutdown()
})

test.afterEach((t) => {
  shutdown()
  t.mock.timers.reset()
})

test("installOverlay skips non-top frames and repeated installations", () => {
  const top = dom.window.top
  dom.window.top = {}
  installOverlay()
  assert.equal(dom.window.__piOverlay, undefined)
  dom.window.top = top

  const api = freshOverlay()
  assert.equal(typeof api.status, "function")
  assert.equal(typeof api.move, "function")
  assert.equal(typeof api.hide, "function")
  const again = freshOverlay()
  assert.equal(again, api)

  // Lazy: no DOM until the first status/move.
  assert.equal(hostEl(), null)
  assert.doesNotThrow(() => api.hide())
})

test("status creates the overlay lazily and arms the busy/idle watchdogs", (t) => {
  dom.document.documentElement.appendChild(dom.document.createElement("div")).id = "__pi-overlay"
  const oldHost = dom.document.getElementById("__pi-overlay")
  const api = freshOverlay()

  api.status("Reading page", true)
  assert.equal(oldHost.isConnected, false)

  const host = hostEl()
  assert.equal(host.getAttribute("aria-hidden"), "true")
  assert.match(host.style.cssText, /position:fixed/)
  const frame = shadow(".frame")
  const pill = shadow(".pill")
  const label = shadow(".label")
  const dot = shadow(".dot")
  const stop = shadow(".stop")
  const cursor = shadow(".cursor")

  assert.equal(label.textContent, "Reading page")
  assert.equal(label.getAttribute("role"), "status")
  assert.equal(label.getAttribute("aria-live"), "polite")
  assert.equal(stop.textContent, "Parar")
  assert.equal(stop.type, "button")
  assert.equal(dot.classList.contains("busy"), true)
  assert.equal(frame.classList.contains("on"), true)
  assert.equal(pill.classList.contains("on"), true)
  assert.equal(frame.style.transition, "none")
  assert.equal(pill.style.transition, "none")

  t.mock.timers.tick(1)
  assert.equal(frame.style.transition, "")
  assert.equal(pill.style.transition, "")

  // Busy watchdog is 20s.
  t.mock.timers.tick(19_998)
  assert.equal(frame.classList.contains("on"), true)
  t.mock.timers.tick(1)
  assert.equal(frame.classList.contains("on"), false)
  assert.equal(pill.classList.contains("on"), false)
  assert.equal(cursor.classList.contains("on"), false)

  // Subsequent status while visible uses the idle watchdog (4s).
  api.status("Next action", false)
  assert.equal(label.textContent, "Next action")
  assert.equal(dot.classList.contains("busy"), false)
  assert.equal(frame.style.transition, "none")
  t.mock.timers.tick(1)
  assert.equal(frame.style.transition, "")
  t.mock.timers.tick(3_998)
  assert.equal(frame.classList.contains("on"), true)
  api.status("Reset timer")
  t.mock.timers.tick(4_000)
  assert.equal(frame.classList.contains("on"), false)

  // hide() clears timers immediately.
  api.status("Busy", true)
  assert.equal(frame.classList.contains("on"), true)
  api.hide()
  assert.equal(frame.classList.contains("on"), false)
  assert.equal(pill.classList.contains("on"), false)
  assert.equal(frame.style.transition, "none")
  t.mock.timers.tick(30_000)
  assert.equal(frame.classList.contains("on"), false)

  // Second show after hide forces a no-transition first frame again.
  api.status("Again", false)
  assert.equal(frame.style.transition, "none")
  t.mock.timers.tick(1)
  assert.equal(frame.style.transition, "")
  // Paused state follows document visibility.
  dom.document.visibilityState = "hidden"
  dom.document.dispatchEvent(new dom.window.Event("visibilitychange"))
  assert.equal(frame.classList.contains("paused"), true)
  dom.document.visibilityState = "visible"
  dom.document.dispatchEvent(new dom.window.Event("visibilitychange"))
  assert.equal(frame.classList.contains("paused"), false)
})

test("move animates the cursor, click ripples and idle timers", (t) => {
  const api = freshOverlay()
  api.move(120, 240, true)

  const host = hostEl()
  assert.ok(host.isConnected)
  const frame = shadow(".frame")
  const pill = shadow(".pill")
  const cursor = shadow(".cursor")
  assert.equal(frame.classList.contains("on"), true)
  assert.equal(pill.classList.contains("on"), true)
  assert.equal(cursor.style.transform, "translate3d(120px, 240px, 0)")
  assert.equal(cursor.classList.contains("on"), true)
  assert.equal(cursor.classList.contains("snap"), false)
  assert.equal(cursor.classList.contains("press"), true)
  assert.equal(cursor.style.transition, "")
  assert.equal(host.shadowRoot.querySelectorAll(".ripple").length, 1)
  const ripple = shadow(".ripple")
  assert.equal(ripple.style.getPropertyValue("--x"), "120px")
  assert.equal(ripple.style.getPropertyValue("--y"), "240px")

  // Press release after 160ms.
  t.mock.timers.tick(160)
  assert.equal(cursor.classList.contains("press"), false)
  // Cursor idles after 3s, ripple removed after 720ms.
  t.mock.timers.tick(2_840)
  assert.equal(cursor.classList.contains("on"), false)
  assert.equal(host.shadowRoot.querySelectorAll(".ripple").length, 0)
  // The non-busy move arms a 7000ms hide (3000 + 4000).
  assert.equal(frame.classList.contains("on"), true)
  t.mock.timers.tick(4_000)
  assert.equal(frame.classList.contains("on"), false)

  // Second move: cursor already placed, no snap class toggling needed.
  api.move(10, 20, false)
  const cursor2 = shadow(".cursor")
  assert.equal(cursor2.style.transform, "translate3d(10px, 20px, 0)")
  assert.equal(cursor2.classList.contains("on"), true)
  assert.equal(host.shadowRoot.querySelectorAll(".ripple").length, 0)

  // Reattach if the host was disconnected.
  shadow(".frame")
  host.remove()
  assert.equal(host.isConnected, false)
  api.move(30, 40, false)
  assert.equal(host.isConnected, true)

  // While a busy action is active, move does not shorten the long watchdog.
  api.status("Busy", true)
  api.move(50, 60, false)
  t.mock.timers.tick(7_000)
  assert.equal(shadow(".frame").classList.contains("on"), true)
  t.mock.timers.tick(13_001)
  assert.equal(shadow(".frame").classList.contains("on"), false)
})

test("status and move pending before DOMContentLoaded are replayed", () => {
  const api = freshOverlay()
  Object.defineProperty(dom.document, "documentElement", {
    configurable: true,
    get: () => null,
  })
  try {
    api.status("Pending", true)
    api.status("Latest", false)
    api.move(33, 44, true)
    assert.equal(hostEl(), null)
  } finally {
    delete (dom.document as any).documentElement
  }
  dom.document.dispatchEvent(new dom.window.Event("DOMContentLoaded"))
  assert.ok(hostEl())
  assert.equal(shadow(".label").textContent, "Latest")
  assert.equal(shadow(".dot").classList.contains("busy"), false)
  assert.equal(shadow(".cursor").style.transform, "translate3d(33px, 44px, 0)")
})

test("stop button sends pi:stop to the background and tolerates failures", async () => {
  const api = freshOverlay()
  api.status("Working", true)
  const stop = shadow(".stop")
  stop.click()
  await Promise.resolve()
  await Promise.resolve()
  assert.deepEqual(messages, [{ type: "pi:stop" }])

  chrome.runtime.sendMessage = async () => {
    throw new Error("service worker unavailable")
  }
  stop.click()
  await Promise.resolve()
  await Promise.resolve()
  assert.deepEqual(messages, [{ type: "pi:stop" }])
})

test("content index installs both the a11y bridge and the overlay", async () => {
  await import("../src/content/index")
  assert.equal(typeof dom.window.__piA11y.generate, "function")
  assert.equal(typeof dom.window.__piA11y.find, "function")
  assert.equal(typeof dom.window.__piOverlay.status, "function")
  dom.window.__piOverlay.status("Indexed", true)
  assert.ok(hostEl())
})

test("overlay first appearance without animation watches requestAnimationFrame", (t) => {
  const api = freshOverlay()
  api.move(1, 2, false)
  const frame = shadow(".frame")
  t.mock.timers.tick(1)
  const cursor = shadow(".cursor")
  assert.equal(cursor.classList.contains("on"), true)
  api.hide()
  t.mock.timers.tick(100)
  assert.equal(frame.classList.contains("on"), false)
})
