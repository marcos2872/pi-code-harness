import test from "node:test"
import assert from "node:assert/strict"
import { createFakeChrome } from "./helpers-tools"

const chrome = createFakeChrome()
;(globalThis as any).chrome = chrome

const types = await import("../src/background/tools/types")
const { ToolRegistry } = await import("../src/background/tools/registry")
const { planTools } = await import("../src/background/tools/plan")
const { uploadTools } = await import("../src/background/tools/upload")
const { gifTools } = await import("../src/background/tools/gif")
const { makeCtx, makeTabs, makePermissions } = await import("./helpers-tools")

test("types helpers parse values defensively", () => {
  assert.equal(types.str("x"), "x")
  assert.equal(types.str(1), undefined)
  assert.equal(types.num(1.5), 1.5)
  assert.equal(types.num(NaN), undefined)
  assert.equal(types.num(Infinity), undefined)
  assert.equal(types.num("1"), undefined)
  assert.equal(types.bool(true), true)
  assert.equal(types.bool(false), false)
  assert.equal(types.bool("true"), undefined)
})

test("truncate respects limits and prefers line boundaries", () => {
  assert.equal(types.truncate("abcdef", 10), "abcdef")
  assert.equal(
    types.truncate("abcdef", 3),
    "abc\n\n[output truncated at 3 characters]",
  )
  assert.equal(
    types.truncate("ab\ncdef", 4),
    "ab\n\n[output truncated at 4 characters]",
  )
  assert.equal(
    types.truncate("\nabcdef", 0),
    "\n\n[output truncated at 0 characters]",
  )
})

test("requireString throws on missing or empty values", () => {
  assert.equal(types.requireString({ a: "v" }, "a"), "v")
  assert.throws(() => types.requireString({}, "a"), /Missing required parameter: a\./)
  assert.throws(() => types.requireString({ a: "" }, "a"), /Missing required parameter: a\./)
  assert.throws(() => types.requireString({ a: 3 }, "a"), /Missing required parameter: a\./)
})

test("treeOptions reads snake_case and camelCase aliases", () => {
  assert.deepEqual(types.treeOptions({}), {
    filter: "all",
    depth: undefined,
    refId: undefined,
    maxChars: undefined,
    includeHidden: undefined,
  })
  assert.deepEqual(
    types.treeOptions({
      filter: "interactive",
      depth: 3,
      ref_id: "ref_2",
      max_chars: 1200,
      include_hidden: true,
    }),
    { filter: "interactive", depth: 3, refId: "ref_2", maxChars: 1200, includeHidden: true },
  )
  assert.deepEqual(
    types.treeOptions({
      filter: "nope",
      refId: "ref_3",
      maxChars: 500,
      includeHidden: false,
    }),
    { filter: "all", depth: undefined, refId: "ref_3", maxChars: 500, includeHidden: false },
  )
})

test("registry lists tools with browser_batch sorted and runs handlers", async () => {
  const registry = new ToolRegistry([
    { beta: async () => ({ content: "b" }), alpha: async (args) => ({ content: `a:${args.x}` }) },
    { gamma: async () => ({ content: "g" }) },
  ])
  assert.deepEqual(registry.list(), ["alpha", "beta", "browser_batch", "gamma"])
  const { ctx } = makeCtx()
  assert.equal((await registry.run("alpha", { x: 1 }, ctx)).content, "a:1")
  assert.equal((await registry.run("browser_beta", {}, ctx)).content, "b")
  assert.equal((await registry.run("gamma", {}, ctx)).content, "g")
  await assert.rejects(() => registry.run("missing", {}, ctx), /Unknown tool: missing\./)

  const abort = new AbortController()
  abort.abort()
  await assert.rejects(
    () => registry.run("alpha", {}, makeCtx({ signal: abort.signal }).ctx),
    /Execution interrupted by the user\./,
  )
})

test("registry batch validates actions and collects results", async () => {
  const registry = new ToolRegistry([
    {
      first: async (args) => ({
        content: `first ${args.v}`,
        images: [{ name: "x.png", mime: "image/png", data: "AA==" }],
      }),
      fails: async () => {
        throw new Error("boom")
      },
    },
  ])
  const { ctx } = makeCtx()
  await assert.rejects(() => registry.run("browser_batch", {}, ctx), /requires `actions`/)
  await assert.rejects(
    () => registry.run("batch", { actions: "x" }, ctx),
    /requires `actions`/,
  )
  await assert.rejects(
    () => registry.run("batch", { actions: Array.from({ length: 21 }, () => ({ name: "first" })) }, ctx),
    /at most 20 actions/,
  )

  const result = await registry.run(
    "batch",
    {
      actions: [
        null,
        { input: { v: 1 } },
        { name: "batch", input: {} },
        { name: "browser_batch", input: {} },
        { name: "first", input: { v: 2 } },
        { name: "first", input: [1, 2] },
        { name: "fails", input: {} },
      ],
    },
    ctx,
  )
  assert.equal(result.metadata?.ok, false)
  assert.equal(result.images?.length, 2)
  const payload = JSON.parse(result.content)
  assert.equal(payload.ok, false)
  assert.equal(payload.results[0].error, "Invalid action.")
  assert.equal(payload.results[0].name, "?")
  assert.equal(payload.results[1].error, "Invalid action name.")
  assert.equal(payload.results[2].error, "Invalid action name.")
  assert.equal(payload.results[3].error, "Invalid action name.")
  assert.equal(payload.results[4].ok, true)
  assert.equal(payload.results[4].output, "first 2")
  assert.equal(payload.results[5].ok, true)
  assert.equal(payload.results[5].output, "first undefined")
  assert.equal(payload.results[6].error, "boom")
  assert.equal(payload.results[6].ok, false)
})

test("registry batch stops when interrupted and omits empty images", async () => {
  const registry = new ToolRegistry([{ ok: async () => ({ content: "ok" }) }])
  const abort = new AbortController()
  let count = 0
  const ctx = makeCtx({
    signal: abort.signal,
    tabs: makeTabs(),
  }).ctx
  const original = ctx.ask
  ctx.ask = original

  // Abort after first action via a handler that aborts.
  const aborting = new ToolRegistry([
    {
      first: async () => {
        count += 1
        abort.abort()
        return { content: "first" }
      },
    },
  ])
  const result = await aborting.run("batch", { actions: [{ name: "first" }, { name: "ok" }] }, ctx)
  assert.equal(count, 1)
  const payload = JSON.parse(result.content)
  assert.equal(payload.ok, false)
  assert.equal(payload.results.length, 2)
  assert.equal(payload.results[1].ok, false)
  assert.equal(payload.results[1].error, "Interrupted by the user.")
  assert.equal(result.images, undefined)

  const good = await registry.run("batch", { actions: [{ name: "ok", input: {} }] }, makeCtx().ctx)
  assert.equal(JSON.parse(good.content).ok, true)
  assert.equal(good.metadata?.ok, true)
  assert.equal(good.images, undefined)
})

test("plan requires non-empty domains and approach", async () => {
  const { ctx } = makeCtx()
  await assert.rejects(
    () => planTools.update_plan({}, ctx),
    /requires `domains` and `approach`/,
  )
  await assert.rejects(
    () => planTools.update_plan({ domains: ["a.test"], approach: [] }, ctx),
    /requires `domains` and `approach`/,
  )
  await assert.rejects(
    () => planTools.update_plan({ domains: [" "], approach: ["step"] }, ctx),
    /requires `domains` and `approach`/,
  )
})

test("plan asks for approval, records session permissions and truncates output", async () => {
  const allowedHosts: string[][] = []
  const { ctx, calls } = makeCtx({
    ask: async (input: any) => {
      calls.ask.push(input)
      return true
    },
    permissions: makePermissions({
      allowForSession: (sessionID: string, host: string) => allowedHosts.push([sessionID, host]),
    }),
  })
  const result = await planTools.update_plan(
    {
      domains: ["https://a.test/path", "b.test", 42],
      approach: ["step one", "", "step two"],
    },
    ctx,
  )
  assert.equal(result.metadata?.approved, true)
  assert.match(result.content, /1\. step one/)
  assert.match(result.content, /2\. step two/)
  assert.deepEqual(allowedHosts, [
    ["session-1", "a.test"],
    ["session-1", "b.test"],
  ])
  assert.equal(calls.ask[0].kind, "plan")
  assert.equal(calls.ask[0].url, "https://a.test/path")
  assert.equal(calls.ask[0].detail, "step one\nstep two")
  assert.deepEqual(calls.ask[0].plan, {
    domains: ["https://a.test/path", "b.test"],
    approach: ["step one", "step two"],
  })

  const long = await planTools.update_plan(
    { domains: ["c.test"], approach: ["x".repeat(5000)] },
    makeCtx().ctx,
  )
  assert.match(long.content, /\[output truncated at 4000 characters\]/)

  const denied = await planTools.update_plan(
    { domains: ["c.test"], approach: ["x"] },
    makeCtx({ ask: async () => false }).ctx,
  )
  assert.equal(denied.metadata?.approved, false)
  assert.match(denied.content, /Plan declined/)
})

function fakeUploadChrome(result: any) {
  chrome.tabs.get = async (id: number) => ({
    id,
    title: "Upload page",
    url: "https://upload.test/",
  })
  chrome.scripting.executeScript = async (options: any) => {
    if (options.files) return []
    const [fn, params] = options.args ?? []
    if (fn === "uploadFiles") return [{ result }]
    return [{ result: undefined }]
  }
}

test("upload validates files and parameters", async () => {
  fakeUploadChrome({ ok: true, target: "input" })
  const { ctx } = makeCtx()
  await assert.rejects(() => uploadTools.upload_image({ files: [] }, ctx), /Missing required parameter: ref\./)
  await assert.rejects(
    () => uploadTools.upload_image({ ref: "ref_1", files: "nope" }, ctx),
    /Provide `files`/,
  )
  await assert.rejects(
    () => uploadTools.upload_image({ ref: "ref_1", files: [{ data: "" }] }, ctx),
    /Provide `files`/,
  )
  await assert.rejects(
    () =>
      uploadTools.upload_image(
        { ref: "ref_1", files: [{ data: "A".repeat(7 * 1024 * 1024 + 1), name: "big.bin" }] },
        ctx,
      ),
    /File big\.bin exceeds/,
  )
})

test("upload denies, uploads with input or drop and reports failures", async () => {
  fakeUploadChrome({ ok: true, target: "input" })
  const captured: any[] = []
  chrome.scripting.executeScript = async (options: any) => {
    captured.push(options)
    if (options.files) return []
    const [fn] = options.args ?? []
    if (fn === "uploadFiles") return [{ result: { ok: true, target: "input" } }]
    return [{ result: undefined }]
  }
  let asked: any
  const { ctx, calls } = makeCtx({
    ask: async (input: any) => {
      asked = input
      return true
    },
  })
  const result = await uploadTools.upload_image(
    {
      ref: "ref_1",
      files: [
        { data: "AAAA", name: "  photo.png  ", mimeType: "image/png" },
        { data: "BBBB", mime_type: "text/plain" },
        null,
        { name: "empty" },
        { data: "CCCC" },
        { data: "DDDD", name: "fourth.bin" },
      ],
    },
    ctx,
  )
  assert.match(result.content, /photo\.png/)
  assert.match(result.content, /via file input/)
  assert.equal(result.metadata?.count, 3)
  assert.equal(asked.tool, "upload_image")
  assert.equal(asked.detail, "photo.png, file-2.bin, file-3.bin")
  assert.equal(asked.url, "https://upload.test/")
  assert.equal(calls.indicator[0][1], "Uploading file")
  assert.equal(calls.hideIndicator.length, 1)
  assert.ok(captured.some((entry) => entry.args?.[0] === "uploadFiles"))
  const uploadCall = captured.find((entry) => entry.args?.[0] === "uploadFiles")
  assert.deepEqual(uploadCall.args[1][1][0], {
    data: "AAAA",
    name: "photo.png",
    mimeType: "image/png",
  })
  assert.deepEqual(uploadCall.args[1][1][1].mimeType, "text/plain")

  chrome.scripting.executeScript = async (options: any) => {
    if (options.files) return []
    return [{ result: { ok: true, target: "drop" } }]
  }
  const dropped = await uploadTools.upload_image(
    { ref: "f2_ref_1", files: [{ data: "AAAA" }] },
    makeCtx().ctx,
  )
  assert.match(dropped.content, /drag & drop/)

  const denied = await uploadTools.upload_image(
    { ref: "ref_1", files: [{ data: "AAAA" }] },
    makeCtx({ ask: async () => false }).ctx,
  )
  assert.match(denied.content, /Upload denied/)

  chrome.scripting.executeScript = async (options: any) => {
    if (options.files) return []
    return [{ result: { ok: false, error: "nope" } }]
  }
  await assert.rejects(
    () => uploadTools.upload_image({ ref: "ref_1", files: [{ data: "AAAA" }] }, makeCtx().ctx),
    /^Error: nope$/,
  )

  chrome.scripting.executeScript = async (options: any) => {
    if (options.files) return []
    return [{ result: { ok: false } }]
  }
  await assert.rejects(
    () => uploadTools.upload_image({ ref: "ref_1", files: [{ data: "AAAA" }] }, makeCtx().ctx),
    /Failed to send the file\./,
  )

  // Tab lookup failure still asks without a URL.
  chrome.tabs.get = async () => {
    throw new Error("gone")
  }
  chrome.scripting.executeScript = async (options: any) => {
    if (options.files) return []
    return [{ result: { ok: true, target: "input" } }]
  }
  let askUrl: any = "unset"
  const ok = await uploadTools.upload_image(
    { ref: "ref_1", files: [{ data: "AAAA", name: "a.png" }] },
    makeCtx({
      ask: async (input: any) => {
        askUrl = input.url
        return true
      },
    }).ctx,
  )
  assert.match(ok.content, /uploaded/)
  assert.equal(askUrl, undefined)
})

test("gif start, stop and unknown actions", async () => {
  const events: string[][] = []
  const recording: any = {
    count: 0,
    active: false,
    start: (sessionID: string) => {
      events.push(["start", sessionID])
      recording.active = true
    },
    capture: async (tabId: number, label: string) => {
      events.push(["capture", String(tabId), label])
      recording.count += 1
    },
    stop: async () => {
      events.push(["stop"])
      recording.active = false
    },
    take: async () => [],
    clear: () => events.push(["clear"]),
  }
  const tools = gifTools(recording)
  const { ctx } = makeCtx()
  const started = await tools.gif_creator({ action: "start" }, ctx)
  assert.match(started.content, /Recording started/)
  assert.deepEqual(events[0], ["start", "session-1"])
  assert.deepEqual(events[1], ["capture", "1", "recording start"])

  const stopped = await tools.gif_creator({ action: "stop" }, ctx)
  assert.match(stopped.content, /Recording stopped \(1 frame\(s\)\)/)

  await assert.rejects(
    () => tools.gif_creator({ action: "wat" }, ctx),
    /Unknown action: wat\./,
  )
  await assert.rejects(
    () => tools.gif_creator({}, ctx),
    /Missing required parameter: action\./,
  )
  await assert.rejects(
    () => tools.gif_creator({ action: "export" }, ctx),
    /No frames recorded/,
  )
})

test("gif export asks, sends message, downloads and returns image", async () => {
  const frames = [
    { data: "AAAA", label: "one" },
    { data: "BBBB", label: "two" },
  ]
  const recording: any = {
    count: 2,
    start: () => {},
    capture: async () => {},
    stop: async () => {},
    take: async () => frames,
    clear: () => events.push(["clear"]),
  }
  const events: any[] = []
  chrome.runtime.sendMessage = async (message: any) => {
    events.push(["message", message])
    return { data: "R0lGODlh" }
  }
  chrome.downloads.download = async (options: any) => {
    events.push(["download", options])
    return 7
  }
  chrome.tabs.get = async (id: number) => ({ id, title: "GIF", url: "https://gif.test/" })

  let asked: any
  const { ctx } = makeCtx({
    tabs: makeTabs({ resolveTab: async () => ({ tabId: 9, groupId: 1 }) }),
    ask: async (input: any) => {
      asked = input
      return true
    },
  })
  const tools = gifTools(recording)
  const result = await tools.gif_creator({ action: "export" }, ctx)
  assert.equal(result.images?.[0]?.mime, "image/gif")
  assert.equal(result.images?.[0]?.data, "R0lGODlh")
  assert.equal(result.metadata?.frames, 2)
  assert.match(result.content, /GIF generated \(2 frames/)
  assert.equal(asked.url, "https://gif.test/")
  assert.equal(asked.detail, "2 frames")
  assert.equal(events.find((e) => e[0] === "message")[1].type, "ENCODE_GIF")
  assert.equal(events.find((e) => e[0] === "message")[1].delay, 600)
  assert.match(events.find((e) => e[0] === "download")[1].url, /^data:image\/gif;base64,/)
  assert.ok(events.some((e) => e[0] === "clear"))
})

test("gif export handles denial, offscreen errors and download failures", async () => {
  const recording: any = {
    count: 1,
    start: () => {},
    capture: async () => {},
    stop: async () => {},
    take: async () => [{ data: "AAAA", label: "one" }],
    clear: () => {},
  }
  const tools = gifTools(recording)

  const denied = await tools.gif_creator(
    { action: "export" },
    makeCtx({ ask: async () => false }).ctx,
  )
  assert.match(denied.content, /Export denied/)

  chrome.runtime.sendMessage = async () => ({ error: "offscreen boom" })
  await assert.rejects(
    () => tools.gif_creator({ action: "export" }, makeCtx().ctx),
    /offscreen boom/,
  )

  chrome.runtime.sendMessage = async () => undefined
  await assert.rejects(
    () => tools.gif_creator({ action: "export" }, makeCtx().ctx),
    /Failed to generate the GIF/,
  )

  chrome.runtime.sendMessage = async () => ({ data: "R0lGODlh" })
  chrome.downloads.download = async () => {
    throw new Error("download blocked")
  }
  chrome.tabs.get = async () => {
    throw new Error("tab gone")
  }
  const result = await tools.gif_creator(
    { action: "export", tabId: 4 },
    makeCtx().ctx,
  )
  assert.match(result.content, /GIF generated/)
  assert.equal(result.metadata?.filename.startsWith("pi-browser-"), true)
})
