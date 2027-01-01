/**
 * Transcrição de voz para o editor via OpenRouter (Fish Audio Transcribe 2 Pro free).
 *
 * Atalho `f2` (no arapua), `alt+m`/`ctrl+alt+m` (terminais normais). O estado do
 * microfone aparece como status `mic` na linha nativa de status do rodapé, sem
 * substituir o rodapé do Pi. Ao parar, o WAV é enviado para
 * `/api/v1/audio/transcriptions` em português, as tags/cues do Fish Audio são
 * limpas e o texto é inserido no campo de input. `/transcribe` pede e salva a
 * chave do OpenRouter em `<agent-dir>/transcribe.json`.
 */

import { execFileSync, spawn } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  getAgentDir,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent"
import {
  TRANSCRIBE_FALLBACK_SHORTCUT,
  TRANSCRIBE_FKEY_SHORTCUT,
  TRANSCRIBE_MODEL,
  TRANSCRIBE_SHORTCUT,
  clearTranscribeConfig,
  readTranscribeConfig,
  resolveApiKey,
  transcribeAudio,
  writeTranscribeConfig,
} from "../lib/transcribe.ts"

export interface AudioRecorder {
  stop(): void
  kill(): void
  done: Promise<void>
}

export interface TranscribeDeps {
  startRecorder?: (wavPath: string) => AudioRecorder
  transcribe?: typeof transcribeAudio
}

type State = "idle" | "recording" | "transcribing"

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export interface WpctlSource {
  id: number
  isDefault: boolean
}

export function parseWpctlSources(status: string): WpctlSource[] {
  const lines = status.split("\n")
  const start = lines.findIndex((line) => /Sources:\s*$/.test(line))
  if (start < 0) return []
  const sources: WpctlSource[] = []
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i]!
    if (!line.includes("│")) break
    const match = line.match(/^\s*[│|]?\s*(\*)?\s*(\d+)\.\s/)
    if (match) sources.push({ id: Number(match[2]), isDefault: Boolean(match[1]) })
  }
  return sources
}

function runWpctl(cmd: string, args: string[]): string | undefined {
  try {
    return execFileSync(cmd, args, {
      encoding: "utf8",
      timeout: 1500,
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, LC_ALL: "C" },
    })
  } catch {
    return undefined
  }
}

function inspectSource(
  run: (cmd: string, args: string[]) => string | undefined,
  id: number,
): { name?: string; bluetooth: boolean } | undefined {
  const text = run("wpctl", ["inspect", String(id)])
  if (!text) return undefined
  const name = text.match(/node\.name\s*=\s*"([^"]+)"/)?.[1]
  const bluetooth = /device\.bus\s*=\s*"bluetooth"/.test(text) || /bluez/i.test(text)
  return { name, bluetooth }
}

/**
 * Evita a fonte Bluetooth: abrir o perfil HFP derruba o btusb (lockup de CPU)
 * em algumas máquinas. Mantém a fonte padrão se ela já não for Bluetooth.
 */
export function pickCaptureDevice(
  run: (cmd: string, args: string[]) => string | undefined = runWpctl,
): string | undefined {
  const status = run("wpctl", ["status"])
  if (!status) return undefined
  const sources = parseWpctlSources(status)
  if (sources.length === 0) return undefined
  const inspects = sources.map((source) => ({ source, info: inspectSource(run, source.id) }))
  const padrao = inspects.find(({ source }) => source.isDefault)
  if (padrao?.info && !padrao.info.bluetooth) return undefined
  return inspects.find(({ info }) => info?.name && !info.bluetooth)?.info?.name
}

/** Grava WAV mono 16 kHz pelo PulseAudio/PipeWire já disponível no sistema. */
export function startGstreamerRecorder(
  output: string,
  device: string | undefined = pickCaptureDevice(),
): AudioRecorder {
  const capture = device ? ["pulsesrc", `device=${device}`] : ["pulsesrc"]
  const child = spawn(
    "gst-launch-1.0",
    [
      "-q",
      "-e",
      ...capture,
      "!", 
      "audioconvert",
      "!",
      "audioresample",
      "!",
      "audio/x-raw,rate=16000,channels=1,format=S16LE",
      "!",
      "wavenc",
      "!",
      "filesink",
      `location=${output}`,
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  )
  let stderr = ""
  child.stderr?.on("data", (chunk) => {
    stderr = (stderr + String(chunk)).slice(-1000)
  })

  const done = new Promise<void>((resolve, reject) => {
    let settled = false
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      fn()
    }
    child.once("error", (error) => finish(() => reject(new Error(errorMessage(error)))))
    child.once("exit", (code, signal) => {
      if (code === 0 || signal === "SIGINT") finish(() => resolve())
      else finish(() => reject(new Error(stderr.trim() || `gst-launch saiu (${code ?? signal})`)))
    })
  })
  done.catch(() => {})

  let stopSent = false
  return {
    done,
    stop() {
      if (stopSent) return
      stopSent = true
      try {
        child.kill("SIGINT")
      } catch {}
    },
    kill() {
      try {
        child.kill("SIGKILL")
      } catch {}
    },
  }
}

export function installTranscribe(pi: ExtensionAPI, deps: TranscribeDeps = {}): void {
  const startRecorder = deps.startRecorder ?? startGstreamerRecorder
  const transcribe = deps.transcribe ?? transcribeAudio

  let state: State = "idle"
  let latestCtx: ExtensionContext | undefined
  let activeRecorder: AudioRecorder | undefined
  let tempDir: string | undefined
  let wavPath: string | undefined
  let configured = false

  function refreshConfigured(): void {
    configured = Boolean(resolveApiKey(getAgentDir()))
  }

  function updateMicStatus(): void {
    const target = latestCtx
    if (!target?.hasUI) return
    const label =
      state === "recording" ? "● mic" : state === "transcribing" ? "... mic" : "mic"
    target.ui.setStatus("mic", label)
  }

  function cleanupTemp(): void {
    if (tempDir) {
      try {
        rmSync(tempDir, { recursive: true, force: true })
      } catch {}
    }
    tempDir = undefined
    wavPath = undefined
  }

  function statusLine(): string {
    const agentDir = getAgentDir()
    const salva = readTranscribeConfig(agentDir).apiKey
    if (!resolveApiKey(agentDir)) {
      return "Transcrição não configurada. Rode /transcribe e informe a chave do OpenRouter."
    }
    const origem = salva ? "chave salva" : "OPENROUTER_API_KEY"
    return `Transcrição pronta (OpenRouter · ${TRANSCRIBE_MODEL} · pt · ${origem}). Use F2 dentro do arapua (ou Alt+M / Ctrl+Alt+M fora dele); /transcribe troca a chave e /transcribe limpar remove.`
  }

  async function finishRecording(ctx: ExtensionContext, recorder: AudioRecorder): Promise<void> {
    state = "transcribing"
    updateMicStatus()
    const dir = tempDir
    const path = wavPath
    try {
      recorder.stop()
      await recorder.done
      if (activeRecorder === recorder) activeRecorder = undefined
      if (!path) throw new Error("Arquivo de áudio não encontrado.")
      const audio = readFileSync(path)
      if (audio.length === 0) throw new Error("Gravação vazia.")
      const apiKey = resolveApiKey(getAgentDir())
      if (!apiKey) throw new Error("Chave do OpenRouter não configurada. Rode /transcribe.")

      const text = await transcribe({ apiKey, audio })
      const current = latestCtx
      if (current) {
        const existing = typeof current.ui.getEditorText === "function" ? current.ui.getEditorText() : ""
        const next = existing.trim() === "" ? text : `${existing.replace(/\s+$/, "")} ${text}`
        if (typeof current.ui.setEditorText === "function") current.ui.setEditorText(next)
      }
    } catch (error) {
      ctx.ui.notify(`Transcrição falhou: ${errorMessage(error)}`, "error")
    } finally {
      if (dir === tempDir) cleanupTemp()
      activeRecorder = undefined
      state = "idle"
      updateMicStatus()
    }
  }

  function startRecording(ctx: ExtensionContext): void {
    refreshConfigured()
    if (!configured) {
      ctx.ui.notify("Chave do OpenRouter não configurada. Rode /transcribe.", "warning")
      updateMicStatus()
      return
    }
    const dir = mkdtempSync(join(tmpdir(), "pi-transcribe-"))
    const path = join(dir, "audio.wav")
    let recorder: AudioRecorder
    try {
      recorder = startRecorder(path)
    } catch (error) {
      rmSync(dir, { recursive: true, force: true })
      ctx.ui.notify(`Falha ao iniciar gravação: ${errorMessage(error)}`, "error")
      return
    }

    tempDir = dir
    wavPath = path
    activeRecorder = recorder
    state = "recording"
    updateMicStatus()

    recorder.done.then(
      () => {
        if (state === "recording" && activeRecorder === recorder) {
          void finishRecording(ctx, recorder)
        }
      },
      (error) => {
        if (activeRecorder !== recorder || state !== "recording") return
        activeRecorder = undefined
        state = "idle"
        cleanupTemp()
        updateMicStatus()
        ctx.ui.notify(`Falha na gravação: ${errorMessage(error)}`, "error")
      },
    )
  }

  async function toggle(ctx: ExtensionContext | undefined): Promise<void> {
    if (!ctx) return
    latestCtx = ctx
    if (state === "transcribing") {
      ctx.ui.notify("Aguarde a transcrição terminar.", "info")
      return
    }
    if (state === "recording") {
      const recorder = activeRecorder
      if (recorder) await finishRecording(ctx, recorder)
      return
    }
    startRecording(ctx)
  }

  async function requestKey(ctx: ExtensionContext): Promise<void> {
    if (typeof ctx.ui.input !== "function") return
    const tinhaChave = Boolean(resolveApiKey(getAgentDir()))
    const entrada = await ctx.ui.input(
      "Chave da API do OpenRouter",
      tinhaChave ? "sk-or-v1-... (vazio mantém a chave atual)" : "sk-or-v1-...",
    )
    const apiKey = typeof entrada === "string" ? entrada.trim() : ""
    if (!apiKey) {
      ctx.ui.notify(
        tinhaChave ? "Chave atual mantida." : "Configuração cancelada: chave vazia.",
        tinhaChave ? "info" : "warning",
      )
      return
    }
    writeTranscribeConfig(getAgentDir(), { apiKey })
    refreshConfigured()
    ctx.ui.notify(
      tinhaChave
        ? "Chave do OpenRouter substituída. Use Alt+M (F2 no arapua) para ditar."
        : "Chave do OpenRouter salva. Use Alt+M (F2 no arapua) para ditar.",
      "info",
    )
    updateMicStatus()
  }

  pi.on("session_start", (_event, ctx) => {
    latestCtx = ctx
    refreshConfigured()
    updateMicStatus()
  })

  pi.on("session_shutdown", () => {
    activeRecorder?.kill()
    activeRecorder = undefined
    state = "idle"
    cleanupTemp()
    try {
      if (latestCtx?.hasUI) latestCtx.ui.setStatus("mic", undefined)
    } catch {}
    latestCtx = undefined
  })

  pi.registerCommand("transcribe", {
    description: "Configura a transcrição de voz via OpenRouter (/transcribe [status|chave|limpar])",
    handler: async (args, ctx) => {
      latestCtx = ctx
      const comando = args.trim().toLowerCase()
      const agentDir = getAgentDir()

      if (comando === "limpar" || comando === "clear") {
        clearTranscribeConfig(agentDir)
        refreshConfigured()
        if (ctx.hasUI) {
          ctx.ui.notify("Chave do OpenRouter removida.", "info")
          updateMicStatus()
        } else {
          process.stdout.write("Chave do OpenRouter removida.\n")
        }
        return
      }

      if (!comando || comando === "chave" || comando === "key") {
        if (!ctx.hasUI) {
          if (comando) {
            process.stdout.write("Rode /transcribe no modo interativo para informar a chave.\n")
          } else if (!resolveApiKey(agentDir)) {
            const fluxo = ctx.mode === "json" ? process.stderr : process.stdout
            fluxo.write("Chave do OpenRouter não configurada. Rode /transcribe no modo interativo.\n")
          } else {
            process.stdout.write(`${statusLine()}\n`)
          }
          return
        }
        await requestKey(ctx)
        return
      }

      if (comando !== "status") {
        if (ctx.hasUI) ctx.ui.notify("Uso: /transcribe [status|chave|limpar]", "warning")
        else process.stdout.write("Uso: /transcribe [status|chave|limpar]\n")
        return
      }

      if (!resolveApiKey(agentDir) && !ctx.hasUI) {
        const fluxo = ctx.mode === "json" ? process.stderr : process.stdout
        fluxo.write("Chave do OpenRouter não configurada. Rode /transcribe no modo interativo.\n")
        return
      }

      const status = statusLine()
      if (ctx.hasUI) {
        ctx.ui.notify(status, "info")
        refreshConfigured()
        updateMicStatus()
      } else {
        process.stdout.write(`${status}\n`)
      }
    },
  })

  if (typeof pi.registerShortcut === "function") {
    for (const shortcut of [
      TRANSCRIBE_SHORTCUT,
      TRANSCRIBE_FALLBACK_SHORTCUT,
      TRANSCRIBE_FKEY_SHORTCUT,
    ]) {
      pi.registerShortcut(shortcut, {
        description: "Inicia/para a transcrição de voz no editor",
        handler: async (ctx) => {
          await toggle(ctx)
        },
      })
    }
  }
}

export default function transcribeExtension(pi: ExtensionAPI): void {
  installTranscribe(pi)
}
