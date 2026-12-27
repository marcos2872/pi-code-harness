/**
 * Transcrição de voz para o editor via OpenRouter (Fish Audio Transcribe 2 Pro free).
 *
 * Atalho `f2` (no arapua), `alt+m`/`ctrl+alt+m` (terminais normais) ou clique no
 * microfone fixo à direita da linha
 * de status do rodapé alterna gravação. Ao parar, o WAV é enviado para
 * `/api/v1/audio/transcriptions` em português, as tags/cues do Fish Audio são
 * limpas e o texto é inserido no campo de input. `/transcribe` pede e salva a
 * chave do OpenRouter em `<agent-dir>/transcribe.json`.
 */

import { spawn } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  FooterComponent,
  getAgentDir,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent"
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui"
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

interface FooterTheme {
  fg(color: string, text: string): string
}

type State = "idle" | "recording" | "transcribing"

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Grava WAV mono 16 kHz pelo PulseAudio/PipeWire já disponível no sistema. */
export function startGstreamerRecorder(output: string): AudioRecorder {
  const child = spawn(
    "gst-launch-1.0",
    [
      "-q",
      "-e",
      "pulsesrc",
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
  let footerRender: (() => void) | undefined

  function refreshConfigured(): void {
    configured = Boolean(resolveApiKey(getAgentDir()))
  }

  function requestFooterRender(): void {
    footerRender?.()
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
    return `Transcrição pronta (OpenRouter · ${TRANSCRIBE_MODEL} · pt · ${origem}). Use F2 dentro do arapua (ou Alt+M / Ctrl+Alt+M fora dele), ou clique em mic no rodapé; /transcribe troca a chave e /transcribe limpar remove.`
  }

  function footerSession(ctx: ExtensionContext): any {
    const manager: any = ctx.sessionManager
    return {
      sessionManager: {
        getEntryCount: () =>
          typeof manager.getEntryCount === "function"
            ? manager.getEntryCount()
            : manager.getEntries().length,
        getEntries: () => manager.getEntries(),
        getSessionId: () => manager.getSessionId(),
        getLeafId: () => manager.getLeafId(),
        getCwd: () => manager.getCwd(),
        getSessionName: () => manager.getSessionName(),
      },
      getContextUsage: () =>
        typeof ctx.getContextUsage === "function" ? ctx.getContextUsage() : undefined,
      model: ctx.model,
      routedModel: undefined,
      state: { model: ctx.model, thinkingLevel: ctx.thinkingLevel },
      modelRuntime: { isUsingSubscription: () => false },
    }
  }

  function renderMic(theme: FooterTheme): string {
    if (state === "recording") return ` ${theme.fg("error", "● mic")}`
    if (state === "transcribing") return ` ${theme.fg("warning", "... mic")}`
    return ` ${theme.fg("accent", "mic")}`
  }

  class TranscribeFooter {
    private readonly base: FooterComponent
    private readonly theme: FooterTheme
    private micStart = 0
    private micEnd = 0
    private readonly statusLineY = 2

    constructor(ctx: ExtensionContext, footerData: any, theme: FooterTheme) {
      this.theme = theme
      this.base = new FooterComponent(footerSession(ctx), footerData)
    }

    render(width: number): string[] {
      const lines = [...this.base.render(width)]
      while (lines.length < 3) lines.push("")
      const statusLine = lines[2] ?? ""
      const mic = renderMic(this.theme)
      const micWidth = visibleWidth(mic)
      const leftMax = Math.max(0, width - micWidth - 1)
      const left = statusLine
        ? truncateToWidth(statusLine, leftMax, this.theme.fg("dim", "..."))
        : ""
      const padding = " ".repeat(Math.max(0, width - visibleWidth(left) - micWidth))
      lines[2] = truncateToWidth(`${left}${padding}${mic}`, width, "")
      this.micStart = Math.max(0, width - micWidth)
      this.micEnd = width
      return lines
    }

    handleMouse(event: any): { handled: true } | undefined {
      if (event?.type !== "click" || event?.button !== "left") return undefined
      if (event?.y !== this.statusLineY) return undefined
      if (event.x < this.micStart || event.x >= this.micEnd) return undefined
      void toggle(latestCtx)
      return { handled: true }
    }

    invalidate(): void {
      this.base.invalidate()
    }

    dispose(): void {
      this.base.dispose()
    }
  }

  function installFooter(ctx: ExtensionContext): void {
    if (!ctx.hasUI) return
    const ui: any = ctx.ui
    if (typeof ui?.setFooter !== "function") return
    ui.setFooter((tui: any, theme: FooterTheme, footerData: any) => {
      footerRender = () => tui.requestRender()
      return new TranscribeFooter(ctx, footerData, theme)
    })
  }

  async function finishRecording(ctx: ExtensionContext, recorder: AudioRecorder): Promise<void> {
    state = "transcribing"
    requestFooterRender()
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
      requestFooterRender()
    }
  }

  function startRecording(ctx: ExtensionContext): void {
    refreshConfigured()
    if (!configured) {
      ctx.ui.notify("Chave do OpenRouter não configurada. Rode /transcribe.", "warning")
      requestFooterRender()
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
    requestFooterRender()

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
        requestFooterRender()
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
        ? "Chave do OpenRouter substituída. Use Alt+M (F2 no arapua) ou clique em mic para ditar."
        : "Chave do OpenRouter salva. Use Alt+M (F2 no arapua) ou clique em mic para ditar.",
      "info",
    )
    requestFooterRender()
  }

  pi.on("session_start", (_event, ctx) => {
    latestCtx = ctx
    refreshConfigured()
    installFooter(ctx)
  })

  pi.on("session_shutdown", () => {
    activeRecorder?.kill()
    activeRecorder = undefined
    state = "idle"
    cleanupTemp()
    footerRender = undefined
    try {
      if (latestCtx?.hasUI && typeof (latestCtx.ui as any)?.setFooter === "function") {
        (latestCtx.ui as any).setFooter(undefined)
      }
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
          requestFooterRender()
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
        requestFooterRender()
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
