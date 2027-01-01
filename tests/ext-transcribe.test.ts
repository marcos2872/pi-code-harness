import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import test from "node:test"
import transcribeExtension, {
  installTranscribe,
  parseWpctlSources,
  pickCaptureDevice,
  startGstreamerRecorder,
  type AudioRecorder,
} from "../pi/extensions/transcribe.ts"
import { initTheme } from "@earendil-works/pi-coding-agent"
import { writeTranscribeConfig } from "../pi/lib/transcribe.ts"
import { createCustomUiHarness, createFakePi } from "./helpers/extension-harness.ts"

initTheme("dark")

const WAV_BYTES = Buffer.from("RIFFfake")

async function waitUntil(check: () => boolean, ms = 2000): Promise<void> {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timeout waiting condition")
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

async function withAgentDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "pi-code-transcribe-"))
  const prevDir = process.env.PI_CODING_AGENT_DIR
  const prevKey = process.env.OPENROUTER_API_KEY
  process.env.PI_CODING_AGENT_DIR = dir
  delete process.env.OPENROUTER_API_KEY
  try {
    await fn(dir)
  } finally {
    if (prevDir === undefined) delete process.env.PI_CODING_AGENT_DIR
    else process.env.PI_CODING_AGENT_DIR = prevDir
    if (prevKey === undefined) delete process.env.OPENROUTER_API_KEY
    else process.env.OPENROUTER_API_KEY = prevKey
    rmSync(dir, { recursive: true, force: true })
  }
}

function fakeRecorderFactory(options: { write?: boolean } = {}) {
  const recorders: Array<
    AudioRecorder & {
      wavPath: string
      calls: { stop: number; kill: number }
      finishNatural(): void
      fail(error: Error): void
    }
  > = []
  const startRecorder = (wavPath: string): AudioRecorder => {
    let resolveDone!: () => void
    let rejectDone!: (error: Error) => void
    const done = new Promise<void>((resolve, reject) => {
      resolveDone = resolve
      rejectDone = reject
    })
    let stopped = false
    const recorder = {
      wavPath,
      calls: { stop: 0, kill: 0 },
      done,
      stop() {
        if (stopped) return
        stopped = true
        recorder.calls.stop += 1
        if (options.write !== false) writeFileSync(wavPath, WAV_BYTES)
        resolveDone()
      },
      kill() {
        recorder.calls.kill += 1
        rejectDone(new Error("killed"))
      },
      finishNatural() {
        if (options.write !== false) writeFileSync(wavPath, WAV_BYTES)
        resolveDone()
      },
      fail(error: Error) {
        rejectDone(error)
      },
    }
    recorders.push(recorder)
    return recorder
  }
  return { recorders, startRecorder }
}

function micStatus(h: ReturnType<typeof createCustomUiHarness>): string | undefined {
  return h.statuses.filter(([key]) => key === "mic").at(-1)?.[1]
}

test("transcribe /transcribe sempre pede a chave, mantém ao cancelar e substitui ao informar nova", async () => {
  await withAgentDir(async (dir) => {
    const f = createFakePi()
    transcribeExtension(f.pi)
    assert.ok(f.commands.get("transcribe"))
    assert.ok(f.shortcuts.get("alt+m"))
    assert.ok(f.shortcuts.get("ctrl+alt+m"))
    assert.ok(f.shortcuts.get("f2"))
    const h = createCustomUiHarness()
    const command = f.commands.get("transcribe")!
    const configPath = join(dir, "transcribe.json")
    await f.handlers.session_start[0]({}, h.ctx)
    assert.equal(micStatus(h), "mic")

    h.setInputResult(undefined)
    await command.handler("", h.ctx)
    assert.equal(h.inputCalls.length, 1)
    assert.equal(h.inputCalls[0].title, "Chave da API do OpenRouter")
    assert.equal(h.inputCalls[0].placeholder, "sk-or-v1-...")
    assert.match(h.notices.at(-1)![0], /Configuração cancelada/)
    assert.equal(existsSync(configPath), false)

    h.setInputResult("  sk-or-test  ")
    await command.handler("", h.ctx)
    assert.equal(h.inputCalls.length, 2)
    assert.deepEqual(JSON.parse(readFileSync(configPath, "utf8")), { apiKey: "sk-or-test" })
    assert.equal(statSync(configPath).mode & 0o777, 0o600)
    assert.match(h.notices.at(-1)![0], /Chave do OpenRouter salva.*Alt\+M/)

    h.setInputResult(undefined)
    await command.handler("", h.ctx)
    assert.equal(h.inputCalls.length, 3)
    assert.equal(h.inputCalls[2].placeholder, "sk-or-v1-... (vazio mantém a chave atual)")
    assert.match(h.notices.at(-1)![0], /Chave atual mantida/)
    assert.equal(JSON.parse(readFileSync(configPath, "utf8")).apiKey, "sk-or-test")

    h.setInputResult("   ")
    await command.handler("chave", h.ctx)
    assert.equal(h.inputCalls.length, 4)
    assert.match(h.notices.at(-1)![0], /Chave atual mantida/)
    assert.equal(JSON.parse(readFileSync(configPath, "utf8")).apiKey, "sk-or-test")

    h.setInputResult("sk-or-dois")
    await command.handler("", h.ctx)
    assert.equal(h.inputCalls.length, 5)
    assert.equal(JSON.parse(readFileSync(configPath, "utf8")).apiKey, "sk-or-dois")
    assert.match(h.notices.at(-1)![0], /substituída/)

    await command.handler("status", h.ctx)
    assert.equal(h.inputCalls.length, 5)
    assert.match(h.notices.at(-1)![0], /Transcrição pronta/)

    await command.handler("xyz", h.ctx)
    assert.match(h.notices.at(-1)![0], /Uso: \/transcribe \[status\|chave\|limpar\]/)

    await command.handler("limpar", h.ctx)
    assert.equal(existsSync(configPath), false)
    assert.match(h.notices.at(-1)![0], /removida/)
    assert.equal(micStatus(h), "mic")

    await command.handler("status", h.ctx)
    assert.equal(h.inputCalls.length, 5, "status não abre modal")
    assert.match(h.notices.at(-1)![0], /não configurada/)
    await f.handlers.session_shutdown[0]({}, h.ctx)
    assert.equal(h.getFooter(), undefined)
  })
})

test("transcribe funciona sem UI e com chave vinda do ambiente", async () => {
  await withAgentDir(async (dir) => {
    const f = createFakePi()
    installTranscribe(f.pi)
    const command = f.commands.get("transcribe")!
    const headless = createCustomUiHarness({ hasUI: false })

    const originalOut = process.stdout.write
    const originalErr = process.stderr.write
    let stdout = ""
    let stderr = ""
    ;(process.stdout as any).write = (chunk: any) => {
      stdout += String(chunk)
      return true
    }
    ;(process.stderr as any).write = (chunk: any) => {
      stderr += String(chunk)
      return true
    }
    try {
      await command.handler("", headless.ctx)
      assert.match(stdout, /não configurada/)
      await command.handler("chave", headless.ctx)
      assert.match(stdout, /modo interativo/)
      await command.handler("limpar", headless.ctx)
      assert.match(stdout, /removida/)
      await command.handler("xyz", headless.ctx)
      assert.match(stdout, /Uso: \/transcribe/)

      headless.ctx.mode = "json"
      stdout = ""
      await command.handler("", headless.ctx)
      assert.match(stderr, /não configurada/)

      process.env.OPENROUTER_API_KEY = "sk-env"
      await command.handler("", headless.ctx)
      assert.match(stdout, /Transcrição pronta.*OPENROUTER_API_KEY/)
    } finally {
      process.stdout.write = originalOut
      process.stderr.write = originalErr
    }
    assert.equal(existsSync(join(dir, "transcribe.json")), false)
  })
})

test("transcribe atalho grava, transcreve, insere no editor e limpa temporários", async () => {
  await withAgentDir(async (dir) => {
    writeTranscribeConfig(dir, { apiKey: "sk-or-key" })
    const f = createFakePi()
    const fake = fakeRecorderFactory()
    const calls: Array<{ apiKey: string; audio: Uint8Array }> = []
    installTranscribe(f.pi, {
      startRecorder: fake.startRecorder,
      transcribe: async (options: { apiKey: string; audio: Uint8Array }) => {
        calls.push({ apiKey: options.apiKey, audio: options.audio })
        return "olá mundo"
      },
    })
    const h = createCustomUiHarness()
    const shortcut = f.shortcuts.get("alt+m")!
    await f.handlers.session_start[0]({}, h.ctx)

    h.setEditorText("prefixo")
    await shortcut.handler(h.ctx)
    assert.equal(fake.recorders.length, 1)
    assert.equal(fake.recorders[0].wavPath.endsWith("audio.wav"), true)
    assert.equal(micStatus(h), "● mic")
    assert.equal(existsSync(fake.recorders[0].wavPath), false)

    await shortcut.handler(h.ctx)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].apiKey, "sk-or-key")
    assert.equal(Buffer.from(calls[0].audio).toString(), WAV_BYTES.toString())
    assert.equal(h.getEditorText(), "prefixo olá mundo")
    assert.equal(micStatus(h), "mic")
    assert.equal(existsSync(dirname(fake.recorders[0].wavPath)), false)

    h.setEditorText("   ")
    await shortcut.handler(h.ctx)
    await shortcut.handler(h.ctx)
    assert.equal(h.getEditorText(), "olá mundo")
  })
})

test("transcribe usa só status nativo no rodapé e nunca sobrescreve footer, modelo ou thinking", async () => {
  await withAgentDir(async (dir) => {
    writeTranscribeConfig(dir, { apiKey: "sk-or-key" })
    const f = createFakePi()
    const fake = fakeRecorderFactory()
    installTranscribe(f.pi, { startRecorder: fake.startRecorder })
    const h = createCustomUiHarness()
    h.ctx.model = { id: "deepseek-v4.1-flash", provider: "opencode-go" }
    h.ctx.thinkingLevel = "high"
    await f.handlers.session_start[0]({}, h.ctx)
    assert.equal(micStatus(h), "mic")

    h.ctx.model = { id: "kimi-k3.2-flash", provider: "opencode-go" }
    h.ctx.thinkingLevel = "max"
    await f.shortcuts.get("alt+m")!.handler(h.ctx)

    assert.equal(h.getFooter(), undefined, "não deve chamar ui.setFooter")
    assert.equal(f.handlers.model_select, undefined)
    assert.equal(f.handlers.thinking_level_select, undefined)
    assert.deepEqual(h.ctx.model, { id: "kimi-k3.2-flash", provider: "opencode-go" })
    assert.equal(h.ctx.thinkingLevel, "max")
    assert.equal(micStatus(h), "● mic")

    await f.handlers.session_shutdown[0]({}, h.ctx)
    assert.equal(micStatus(h), undefined)
    assert.equal(h.getFooter(), undefined)
  })
})

test("transcribe avisa sem chave, falha ao iniciar, falha na gravação e falha na transcrição", async () => {
  await withAgentDir(async (dir) => {
    const h = createCustomUiHarness()
    const setup = (deps: Parameters<typeof installTranscribe>[1]) => {
      const f = createFakePi()
      installTranscribe(f.pi, deps)
      return f
    }

    await (async () => {
      const f = setup({})
      await f.handlers.session_start[0]({}, h.ctx)
      await f.shortcuts.get("alt+m")!.handler(h.ctx)
      assert.match(h.notices.at(-1)![0], /Chave do OpenRouter não configurada/)
    })()

    writeTranscribeConfig(dir, { apiKey: "sk-or-key" })

    await (async () => {
      const f = setup({
        startRecorder: () => {
          throw new Error("sem gst")
        },
      })
      await f.handlers.session_start[0]({}, h.ctx)
      await f.shortcuts.get("alt+m")!.handler(h.ctx)
      assert.match(h.notices.at(-1)![0], /Falha ao iniciar gravação: sem gst/)
    })()

    await (async () => {
      const fake = fakeRecorderFactory()
      const f = setup({ startRecorder: fake.startRecorder, transcribe: async () => "ok" })
      const shortcut = f.shortcuts.get("alt+m")!
      await f.handlers.session_start[0]({}, h.ctx)
      await shortcut.handler(h.ctx)
      fake.recorders[0].fail(new Error("sem áudio"))
      await waitUntil(() => h.notices.at(-1)![0].includes("Falha na gravação"))
      assert.match(h.notices.at(-1)![0], /Falha na gravação: sem áudio/)
      assert.equal(existsSync(dirname(fake.recorders[0].wavPath)), false)
      await f.handlers.session_shutdown[0]({}, h.ctx)
    })()

    await (async () => {
      const fake = fakeRecorderFactory()
      let rejectTranscribe!: (error: Error) => void
      const f = setup({
        startRecorder: fake.startRecorder,
        transcribe: () => new Promise((_, reject) => (rejectTranscribe = reject)),
      })
      const shortcut = f.shortcuts.get("ctrl+alt+m")!
      await f.handlers.session_start[0]({}, h.ctx)
      await shortcut.handler(h.ctx)
      const stopping = shortcut.handler(h.ctx)
      await waitUntil(() => micStatus(h) === "... mic")
      h.setEditorText("mantido")
      await shortcut.handler(h.ctx)
      assert.match(h.notices.at(-1)![0], /Aguarde a transcrição terminar/)
      rejectTranscribe(new Error("boom"))
      await stopping
      assert.match(h.notices.at(-1)![0], /Transcrição falhou: boom/)
      assert.equal(h.getEditorText(), "mantido")
      assert.equal(existsSync(dirname(fake.recorders[0].wavPath)), false)
      await f.handlers.session_shutdown[0]({}, h.ctx)
    })()
  })
})

test("transcribe transcreve quando o gravador encerra sozinho e limpa ao encerrar sessão", async () => {
  await withAgentDir(async (dir) => {
    writeTranscribeConfig(dir, { apiKey: "sk-or-key" })
    const f = createFakePi()
    const fake = fakeRecorderFactory()
    installTranscribe(f.pi, {
      startRecorder: fake.startRecorder,
      transcribe: async () => "automático",
    })
    const h = createCustomUiHarness()
    const shortcut = f.shortcuts.get("ctrl+alt+m")!
    await f.handlers.session_start[0]({}, h.ctx)

    await shortcut.handler(h.ctx)
    fake.recorders[0].finishNatural()
    await waitUntil(() => h.getEditorText() === "automático")
    assert.equal(existsSync(dirname(fake.recorders[0].wavPath)), false)

    await shortcut.handler(h.ctx)
    assert.equal(fake.recorders.length, 2)
    await f.handlers.session_shutdown[0]({}, h.ctx)
    assert.equal(fake.recorders[1].calls.kill, 1)
    assert.equal(existsSync(dirname(fake.recorders[1].wavPath)), false)
    assert.equal(micStatus(h), undefined)
  })
})

test("pickCaptureDevice evita fonte Bluetooth e mantém o padrão quando seguro", () => {
  const status = [
    "Audio",
    " ├─ Sources:",
    " │  *   54. Mic interno  [vol: 1.00]",
    " │      55. Headset BT",
    " │  ",
    " ├─ Filters:",
  ].join("\n")
  assert.deepEqual(parseWpctlSources(status), [
    { id: 54, isDefault: true },
    { id: 55, isDefault: false },
  ])
  assert.deepEqual(parseWpctlSources("sem seção"), [])

  const internal = '      node.name = "alsa_input.pci-0000_00_1f.3.analog-stereo"\n      device.bus = "pci"'
  const bluetooth = '      node.name = "bluez_input.C4_33_96_12_87_A2.0"\n      device.bus = "bluetooth"'

  // padrão Bluetooth -> escolhe o interno
  const statusBt = [
    "Audio",
    " ├─ Sources:",
    " │  *   55. Headset BT",
    " │      54. Mic interno  [vol: 1.00]",
    " │  ",
    " ├─ Filters:",
  ].join("\n")
  assert.equal(
    pickCaptureDevice((cmd, args) => {
      if (cmd !== "wpctl") return undefined
      if (args[0] === "status") return statusBt
      if (args[0] === "inspect") return args[1] === "55" ? bluetooth : internal
      return undefined
    }),
    "alsa_input.pci-0000_00_1f.3.analog-stereo",
  )
  // padrão já é interno -> mantém default (undefined)
  assert.equal(
    pickCaptureDevice((cmd, args) => {
      if (cmd !== "wpctl") return undefined
      if (args[0] === "status") return status
      if (args[0] === "inspect") return args[1] === "55" ? bluetooth : internal
      return undefined
    }),
    undefined,
  )
  assert.equal(pickCaptureDevice(() => undefined), undefined)
})

test("startGstreamerRecorder reporta binário ausente e tolera stop/kill", async () => {
  const originalPath = process.env.PATH
  process.env.PATH = "/nonexistent"
  try {
    const recorder = startGstreamerRecorder(join(tmpdir(), "pi-transcribe-missing.wav"))
    await assert.rejects(recorder.done, /ENOENT|gst-launch/)
    recorder.stop()
    recorder.stop()
    recorder.kill()
  } finally {
    process.env.PATH = originalPath
  }
})
