import test from "node:test"
import assert from "node:assert/strict"
import { installChrome } from "./helpers-chrome"

installChrome()
const { Recording } = await import("../src/background/recording")

function fakeCdp(shot: (tabId: number) => Promise<string>) {
  return { screenshot: shot } as any
}

test("estado inicial, start, capture, stop e take", async () => {
  const shots: number[] = []
  const rec = new Recording(fakeCdp(async (tabId) => {
    shots.push(tabId)
    return `frame-${shots.length}`
  }))
  assert.equal(rec.active, false)
  assert.equal(rec.count, 0)

  // captura sem start é ignorada
  await rec.capture(1, "noop")
  assert.equal(shots.length, 0)
  assert.equal(rec.count, 0)

  rec.start("s1")
  assert.equal(rec.active, true)
  assert.equal(rec.count, 0)
  await rec.capture(7, "início")
  await rec.capture(8, "ação")
  assert.equal(shots.length, 2)
  assert.equal(rec.count, 2)

  const frames = await rec.take()
  assert.deepEqual(frames, [
    { data: "frame-1", label: "início" },
    { data: "frame-2", label: "ação" },
  ])
  // take retorna cópia
  frames.push({ data: "x", label: "x" })
  assert.equal(rec.count, 2)

  await rec.stop()
  assert.equal(rec.active, false)
  await rec.capture(9, "depois")
  assert.equal(shots.length, 2)
})

test("stop mantém frames para exportação e start limpa", async () => {
  const rec = new Recording(fakeCdp(async () => "d"))
  rec.start("s1")
  await rec.capture(1, "a")
  await rec.stop()
  assert.equal(rec.active, false)
  assert.equal(rec.count, 1)
  assert.deepEqual(await rec.take(), [{ data: "d", label: "a" }])

  rec.start("s2")
  assert.equal(rec.count, 0)
  assert.equal(rec.active, true)
  rec.clear()
  assert.equal(rec.count, 0)
})

test("MAX_FRAMES=30: para de capturar depois do limite", async () => {
  let shots = 0
  const rec = new Recording(fakeCdp(async () => {
    shots += 1
    return `f${shots}`
  }))
  rec.start("s")
  for (let i = 0; i < 35; i += 1) {
    await rec.capture(1, `l${i}`)
  }
  assert.equal(shots, 30)
  assert.equal(rec.count, 30)
})

test("erro no screenshot é ignorado e não adiciona frame", async () => {
  let calls = 0
  const rec = new Recording(fakeCdp(async () => {
    calls += 1
    if (calls === 1) throw new Error("aba fechada")
    return "ok"
  }))
  rec.start("s")
  await rec.capture(1, "falha")
  assert.equal(rec.count, 0)
  await rec.capture(1, "sucesso")
  assert.deepEqual(await rec.take(), [{ data: "ok", label: "sucesso" }])
})

test("flush e take aguardam captura pendente na fila", async () => {
  let resolveShot!: (value: string) => void
  const pendingShot = new Promise<string>((resolve) => {
    resolveShot = resolve
  })
  let shots = 0
  const rec = new Recording(fakeCdp(async () => {
    shots += 1
    if (shots === 1) return pendingShot
    return "second"
  }))
  rec.start("s")
  const capture = rec.capture(1, "primeiro")
  let flushDone = false
  const flush = rec.flush().then(() => {
    flushDone = true
  })
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(flushDone, false)
  assert.equal(rec.count, 0)
  resolveShot("first")
  await Promise.all([capture, flush])
  assert.equal(flushDone, true)
  assert.equal(rec.count, 1)

  // take também aguarda fila pendente
  let resolveSecond!: (value: string) => void
  const second = new Promise<string>((resolve) => {
    resolveSecond = resolve
  })
  shots = 1
  rec.clear()
  // substitui comportamento via novo recording
  const deferred = new Recording(fakeCdp(async () => second))
  deferred.start("s2")
  void deferred.capture(2, "pendente")
  const taking = deferred.take()
  resolveSecond("resolved")
  assert.deepEqual(await taking, [{ data: "resolved", label: "pendente" }])
})
