import test from "node:test"
import assert from "node:assert/strict"
import { register } from "node:module"

register("./helpers-gifenc-loader.mjs", import.meta.url)

// --- fake chrome -----------------------------------------------------------
let listener: any
const runtimeMessages: any[] = []
const chrome: any = {
  runtime: {
    sendMessage: async (message: any) => {
      runtimeMessages.push(message)
      return undefined
    },
    onMessage: {
      addListener(fn: any) {
        listener = fn
      },
    },
  },
}
;(globalThis as any).chrome = chrome

// Capture the keepalive interval before importing offscreen.ts so it never
// keeps the test process alive for 20 seconds.
const realSetInterval = globalThis.setInterval
let intervalCallback: any
let intervalMs = 0
;(globalThis as any).setInterval = ((callback: any, ms: number) => {
  intervalCallback = callback
  intervalMs = ms
  return 0
}) as any

const offscreen = await import("../src/offscreen")
void offscreen
;(globalThis as any).setInterval = realSetInterval

// --- fake canvas / image / audio ------------------------------------------
interface FakeCanvasState {
  canvases: any[]
  contexts: any[]
  mode: "ok" | "no-context" | "get-image-error"
  context: any
}

const canvasState: FakeCanvasState = {
  canvases: [],
  contexts: [],
  mode: "ok",
  context: null,
}

function resetCanvas(mode: FakeCanvasState["mode"] = "ok") {
  canvasState.canvases.length = 0
  canvasState.contexts.length = 0
  canvasState.mode = mode
  canvasState.context = null
}

function makeContext(canvas: any) {
  const calls: any[] = []
  const context: any = {
    calls,
    font: "",
    fillStyle: "",
    textBaseline: "",
    save() {
      calls.push(["save"])
    },
    restore() {
      calls.push(["restore"])
    },
    clearRect(...args: any[]) {
      calls.push(["clearRect", ...args])
    },
    drawImage(...args: any[]) {
      calls.push(["drawImage", ...args])
    },
    measureText(text: string) {
      calls.push(["measureText", text])
      return { width: text.length * 7 }
    },
    roundRect(...args: any[]) {
      calls.push(["roundRect", ...args])
    },
    beginPath() {
      calls.push(["beginPath"])
    },
    fill() {
      calls.push(["fill", context.fillStyle])
    },
    fillText(...args: any[]) {
      calls.push(["fillText", ...args])
    },
    getImageData(_x: number, _y: number, width: number, height: number) {
      calls.push(["getImageData", width, height])
      if (canvasState.mode === "get-image-error") throw new Error("pixels unavailable")
      const data = new Uint8ClampedArray(width * height * 4)
      for (let index = 0; index < width * height; index += 1) {
        data[index * 4] = (index * 37) % 256
        data[index * 4 + 1] = (index * 91) % 256
        data[index * 4 + 2] = (index * 57) % 256
        data[index * 4 + 3] = 255
      }
      return { data, width, height }
    },
  }
  canvasState.context = context
  canvasState.contexts.push(context)
  return context
}

;(globalThis as any).document = {
  createElement(tag: string) {
    assert.equal(tag, "canvas")
    const canvas: any = {
      width: 0,
      height: 0,
      getContext(type: string, options: any) {
        assert.equal(type, "2d")
        assert.deepEqual(options, { willReadFrequently: true })
        if (canvasState.mode === "no-context") return null
        return makeContext(canvas)
      },
    }
    canvasState.canvases.push(canvas)
    return canvas
  },
}

interface BitmapState {
  bitmaps: any[]
  nextWidth: number[]
  nextHeight: number[]
  blobs: any[]
  failWith: ((index: number) => any) | null
}

const bitmapState: BitmapState = {
  bitmaps: [],
  nextWidth: [],
  nextHeight: [],
  blobs: [],
  failWith: null,
}

function resetBitmaps() {
  bitmapState.bitmaps.length = 0
  bitmapState.nextWidth.length = 0
  bitmapState.nextHeight.length = 0
  bitmapState.blobs.length = 0
  bitmapState.failWith = null
}

let bitmapIndex = 0
;(globalThis as any).createImageBitmap = async (blob: any) => {
  const index = bitmapIndex
  bitmapIndex += 1
  bitmapState.blobs.push(blob)
  if (bitmapState.failWith) {
    const failure = bitmapState.failWith(index)
    if (failure !== undefined) throw failure
  }
  const width = bitmapState.nextWidth.shift() ?? 20
  const height = bitmapState.nextHeight.shift() ?? 20
  const bitmap = {
    width,
    height,
    closed: 0,
    close() {
      bitmap.closed += 1
    },
  }
  bitmapState.bitmaps.push(bitmap)
  return bitmap
}

function encode(message: any): Promise<any> {
  return new Promise((resolve) => {
    const handled = listener(message, {}, (response: any) => resolve(response))
    assert.equal(handled, true)
  })
}

test.beforeEach(() => {
  runtimeMessages.length = 0
  bitmapIndex = 0
  resetBitmaps()
  resetCanvas()
})

test("keepalive interval pings SW_KEEPALIVE and swallows failures", async () => {
  assert.equal(intervalMs, 20_000)
  assert.equal(typeof intervalCallback, "function")
  let sent = 0
  chrome.runtime.sendMessage = async (message: any) => {
    sent += 1
    runtimeMessages.push(message)
    return undefined
  }
  intervalCallback()
  assert.deepEqual(runtimeMessages, [{ type: "SW_KEEPALIVE" }])
  assert.equal(sent, 1)

  chrome.runtime.sendMessage = async () => {
    throw new Error("service worker restarting")
  }
  intervalCallback()
  await Promise.resolve()
  await Promise.resolve()
  chrome.runtime.sendMessage = async (message: any) => {
    runtimeMessages.push(message)
    return undefined
  }
})

test("PLAY_NOTIFICATION beeps and reuses the audio context", () => {
  const audioCalls: any[] = []
  let constructed = 0
  class ThrowingAudio {
    constructor() {
      constructed += 1
      throw new Error("autoplay blocked")
    }
  }
  ;(globalThis as any).AudioContext = ThrowingAudio
  assert.equal(listener({ type: "PLAY_NOTIFICATION" }, {}, () => {}), undefined)
  assert.equal(constructed, 1)

  class FakeAudioContext {
    currentTime = 1
    destination = { name: "dest" }
    constructor() {
      constructed += 1
    }
    createOscillator() {
      const osc: any = {
        type: "sine",
        frequency: { value: 0 },
      }
      osc.connect = (node: any) => audioCalls.push(["osc.connect", node])
      osc.start = (time: number) => audioCalls.push(["start", time])
      osc.stop = (time: number) => audioCalls.push(["stop", time])
      return osc
    }
    createGain() {
      const gain: any = {
        gain: {
          setValueAtTime: (value: number, time: number) =>
            audioCalls.push(["setValue", value, time]),
          exponentialRampToValueAtTime: (value: number, time: number) =>
            audioCalls.push(["ramp", value, time]),
        },
      }
      gain.connect = (node: any) => audioCalls.push(["gain.connect", node])
      return gain
    }
  }
  ;(globalThis as any).AudioContext = FakeAudioContext
  listener({ type: "PLAY_NOTIFICATION" }, {}, () => {})
  assert.equal(constructed, 2)
  assert.ok(audioCalls.some((call) => call[0] === "start" && call[1] === 1))
  assert.ok(audioCalls.some((call) => call[0] === "start" && call[1] === 1.16))
  assert.ok(audioCalls.some((call) => call[0] === "stop" && call[1] === 1.16))
  assert.ok(
    audioCalls.some((call) => call[0] === "stop" && Math.abs(call[1] - 1.32) < 1e-9),
  )
  assert.ok(audioCalls.some((call) => call[0] === "setValue" && call[1] === 0.0001))
  assert.ok(audioCalls.some((call) => call[0] === "ramp" && call[1] === 0.08))
  assert.ok(audioCalls.some((call) => call[0] === "gain.connect"))
  const startCountBefore = audioCalls.filter((call) => call[0] === "start").length
  listener({ type: "PLAY_NOTIFICATION" }, {}, () => {})
  assert.equal(constructed, 2)
  assert.equal(audioCalls.filter((call) => call[0] === "start").length, startCountBefore + 2)
})

test("onMessage ignores unrelated messages", () => {
  assert.equal(listener(undefined, {}, () => {}), undefined)
  assert.equal(listener({}, {}, () => {}), undefined)
  assert.equal(listener({ type: "OTHER" }, {}, () => {}), undefined)
})

test("ENCODE_GIF encodes a single frame and decodes base64 correctly", async () => {
  const response = await encode({
    type: "ENCODE_GIF",
    frames: [{ data: "AQIDBA==" }],
    delay: 250,
  })
  assert.equal(typeof response.data, "string")
  assert.ok(response.data.length > 0)
  assert.equal(response.error, undefined)
  assert.equal(canvasState.canvases.length, 1)
  assert.equal(canvasState.canvases[0].width, 20)
  assert.equal(canvasState.canvases[0].height, 20)
  const blob = bitmapState.blobs[0]
  assert.equal(blob.type, "image/png")
  assert.equal(blob.size, 4)
  assert.equal(bitmapState.bitmaps[0].closed, 1)
  assert.ok(canvasState.context.calls.some((call: any) => call[0] === "clearRect"))
  assert.ok(canvasState.context.calls.some((call: any) => call[0] === "drawImage"))
  // No label on the frame -> no text drawing.
  assert.equal(canvasState.context.calls.some((call: any) => call[0] === "fillText"), false)
  // Decoding the generated gif returns GIF bytes (base64 of "GIF8...").
  assert.ok(Buffer.from(response.data, "base64").subarray(0, 3).toString() === "GIF")
})

test("ENCODE_GIF draws labels (truncated to 60 chars) and defaults delay", async () => {
  const longLabel = "L".repeat(80)
  bitmapState.nextWidth.push(100)
  bitmapState.nextHeight.push(40)
  bitmapState.nextWidth.push(100)
  bitmapState.nextHeight.push(40)
  const response = await encode({
    type: "ENCODE_GIF",
    frames: [{ data: "AQID", label: "First" }, { data: "AQID", label: longLabel }],
  })
  assert.equal(typeof response.data, "string")
  assert.equal(bitmapState.bitmaps.length, 2)
  assert.equal(bitmapState.bitmaps[0].closed, 1)
  assert.equal(bitmapState.bitmaps[1].closed, 1)
  const fillTexts = canvasState.context.calls.filter((call: any) => call[0] === "fillText")
  assert.equal(fillTexts.length, 2)
  assert.equal(fillTexts[0][1], "First")
  assert.equal(fillTexts[1][1].length, 60)
  // Label drawing rounds a background box and uses the restore/measureText helpers.
  assert.ok(canvasState.context.calls.some((call: any) => call[0] === "roundRect"))
  assert.ok(canvasState.context.calls.some((call: any) => call[0] === "measureText"))
  assert.ok(canvasState.context.calls.some((call: any) => call[0] === "save"))
  assert.ok(canvasState.context.calls.some((call: any) => call[0] === "restore"))
})

test("ENCODE_GIF scales wide frames down to 800px width", async () => {
  bitmapState.nextWidth.push(1600)
  bitmapState.nextHeight.push(2)
  const response = await encode({ type: "ENCODE_GIF", frames: [{ data: "AQID" }] })
  assert.equal(typeof response.data, "string")
  assert.equal(canvasState.canvases[0].width, 800)
  // height clamps to minimum 2
  assert.equal(canvasState.canvases[0].height, 2)
  assert.ok(canvasState.context.calls.some((call: any) => call[0] === "drawImage" && call[4] === 800))
})

test("ENCODE_GIF returns errors for empty frames, missing canvas and bad frames", async () => {
  assert.deepEqual(await encode({ type: "ENCODE_GIF", frames: [] }), {
    error: "Nenhum quadro para codificar.",
  })
  assert.deepEqual(await encode({ type: "ENCODE_GIF", frames: "not-an-array" }), {
    error: "Nenhum quadro para codificar.",
  })

  resetCanvas("no-context")
  assert.deepEqual(await encode({ type: "ENCODE_GIF", frames: [{ data: "AQID" }] }), {
    error: "Canvas unavailable.",
  })
  assert.equal(bitmapState.bitmaps.length, 1)
  assert.equal(bitmapState.bitmaps[0].closed, 1)

  resetCanvas("get-image-error")
  assert.deepEqual(await encode({ type: "ENCODE_GIF", frames: [{ data: "AQID" }] }), {
    error: "pixels unavailable",
  })
  assert.equal(bitmapState.bitmaps[0].closed, 1)

  resetCanvas()
  bitmapIndex = 0
  bitmapState.failWith = () => new Error("bad image")
  assert.deepEqual(await encode({ type: "ENCODE_GIF", frames: [{ data: "AQID" }] }), {
    error: "bad image",
  })

  resetCanvas()
  bitmapIndex = 0
  bitmapState.failWith = () => "not an error"
  assert.deepEqual(await encode({ type: "ENCODE_GIF", frames: [{ data: "AQID" }] }), {
    error: "Falha ao gerar o GIF.",
  })
})

test("ENCODE_GIF reports decode failures and closes already-created bitmaps", async () => {
  resetCanvas()
  bitmapState.failWith = (index) => (index === 1 ? new Error("second frame failed") : undefined)
  const response = await encode({
    type: "ENCODE_GIF",
    frames: [{ data: "AQID" }, { data: "AQID" }],
  })
  assert.deepEqual(response, { error: "second frame failed" })
  assert.equal(bitmapState.bitmaps.length, 1)
  assert.equal(bitmapState.bitmaps[0].closed, 1)

  // Invalid base64 from atob propagates as an error.
  resetCanvas()
  bitmapState.failWith = null
  const invalid = await encode({ type: "ENCODE_GIF", frames: [{ data: "%%%invalid%%%" }] })
  assert.equal(typeof invalid.error, "string")
  assert.ok(invalid.error.length > 0)
})
