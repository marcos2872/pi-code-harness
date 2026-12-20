import test from "node:test"
import assert from "node:assert/strict"
import { en } from "../src/shared/i18n/en"
import { t, loadLocale, watchLocalePreference } from "../src/shared/i18n/runtime"
import { RELAY_PORT, RELAY_URL, RELAY_PROTOCOL } from "../src/shared/protocol"
import type {
  ImagePayload,
  PermissionMode,
  PermissionDecision,
  PermissionRequest,
  RelayFailure,
  RelayState,
} from "../src/shared/types"

test("runtime t resolves strings, functions and falls back to the key", () => {
  assert.equal(t("common.cancel"), "Cancel")
  assert.equal(t("permission.ask.fillField", { ref: "ref_1" }), "Fill field ref_1")
  assert.equal(t("unknown.key"), "unknown.key")
})

test("runtime t executes every function entry in the catalog", () => {
  const params = new Proxy(
    {
      value: "x",
      status: "ok",
      detail: "detail",
      count: 2,
      error: "boom",
      id: "id",
      title: "Title",
      label: "Label",
      tool: "computer",
      action: "click",
      ref: "ref_1",
      to: "b.test",
      from: "a.test",
      tabId: 3,
      x: 1,
      y: 2,
      state: "ok",
      head: "abc",
      tail: "xyz",
      session: "sess",
      attempt: " (1/3)",
      reason: "timeout",
      baseUrl: "http://127.0.0.1:4096",
      seconds: 5,
      code: 1006,
      status2: 500,
      domain: "example.test",
      host: "",
      detail2: "n/a",
    } as Record<string, unknown>,
    {
      get(target, prop) {
        if (prop in target) return target[prop]
        if (prop === "count" || prop === "seconds" || prop === "code" || prop === "status" || prop === "id") return 1
        return "x"
      },
    },
  )
  for (const [key, value] of Object.entries(en)) {
    if (typeof value === "function") {
      const out = t(key, params)
      assert.equal(typeof out, "string")
      assert.notEqual(out, key)
    }
  }
})

test("runtime t covers catalog function branches", () => {
  assert.equal(t("session.attach.title", { count: 0, error: null }), "Connect current tab")
  assert.equal(t("session.attach.title", { count: 0, error: "Nope" }), "Nope. Click to connect the current tab")
  assert.equal(
    t("session.attach.title", { count: 1, error: null }),
    "1 connected tab. Show tabs or connect a new one",
  )
  assert.equal(
    t("session.attach.title", { count: 2, error: null }),
    "2 connected tabs. Show tabs or connect a new one",
  )
  assert.equal(t("session.attach.aria", { count: 0 }), "Connect current tab")
  assert.equal(t("session.attach.aria", { count: 1 }), "Show 1 connected tab")
  assert.equal(t("session.attach.aria", { count: 3 }), "Show 3 connected tabs")
  assert.equal(t("session.attach.remove", { title: "" }), "Remove tab from the context")
  assert.equal(t("session.attach.remove", { title: "Docs" }), "Remove Docs from the context")
  assert.equal(t("tool.runCount", { count: 1 }), "1 tool")
  assert.equal(t("tool.runCount", { count: 2 }), "2 tools")
  assert.equal(t("tool.runErrors", { count: 1 }), "1 error")
  assert.equal(t("tool.runErrors", { count: 3 }), "3 errors")
  assert.equal(t("notify.formNeedsAnswer", { title: "" }), "The agent needs an answer.")
  assert.equal(t("notify.formNeedsAnswer", { title: "Why?" }), "The agent needs an answer: Why?")
  assert.equal(t("badge.unread", { count: 1 }), "OpenCode Browser: 1 conversation with news")
  assert.equal(t("badge.unread", { count: 2 }), "OpenCode Browser: 2 conversations with news")
  assert.equal(t("permission.allowAlways", { host: "" }), "Always allow for this site")
  assert.equal(t("permission.allowAlways", { host: "a.test" }), "Always allow for a.test")
  assert.equal(t("app.apiTitle", { status: "ok" }), "OpenCode API: ok")
  assert.equal(t("app.apiTitle", { status: "ok", detail: "d" }), "OpenCode API: ok — d")
  assert.equal(t("background.retrying", { attempt: "", reason: "x" }), "Retrying: x")
  assert.equal(t("opencode.timeout", { seconds: 2 }), "OpenCode did not respond within 2s. Is it still running?")
})

test("runtime stores and reload helpers resolve to english", async () => {
  assert.equal(await loadLocale(), "en")
  assert.equal(watchLocalePreference(), undefined)
})

test("protocol constants are stable", () => {
  assert.equal(RELAY_PORT, 8809)
  assert.equal(RELAY_URL, "ws://127.0.0.1:8809")
  assert.equal(RELAY_PROTOCOL, 1)
})

test("shared types compile to expected shapes", () => {
  const image: ImagePayload = { name: "a.png", mime: "image/png", data: "AA==" }
  const mode: PermissionMode = "ask"
  const decision: PermissionDecision = { allowed: true, scope: "once" }
  const request: PermissionRequest = {
    id: "1",
    kind: "plan",
    tool: "update_plan",
    title: "Plan",
    plan: { domains: ["a.test"], approach: ["go"] },
  }
  const failure: RelayFailure = "closed"
  const state: RelayState = { connected: false, url: RELAY_URL, reason: failure }
  assert.equal(image.name, "a.png")
  assert.equal(mode, "ask")
  assert.equal(decision.allowed, true)
  assert.equal(request.kind, "plan")
  assert.equal(state.connected, false)
})
