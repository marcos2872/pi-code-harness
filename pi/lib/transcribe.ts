/**
 * Transcrição de voz via OpenRouter (Fish Audio Transcribe 2 Pro free).
 *
 * Helpers puros: limpeza das tags/cues do Fish Audio, chamada STT e leitura/
 * gravação da chave. Gravação de áudio e UI ficam na extensão.
 */

import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

export const TRANSCRIBE_MODEL = "fish-audio/transcribe-2-pro:free"
export const TRANSCRIBE_URL = "https://openrouter.ai/api/v1/audio/transcriptions"
export const TRANSCRIBE_LANGUAGE = "pt"
export const TRANSCRIBE_SHORTCUT = "alt+m"
export const TRANSCRIBE_FALLBACK_SHORTCUT = "ctrl+alt+m"
export const TRANSCRIBE_FKEY_SHORTCUT = "f2"
export const TRANSCRIBE_CONFIG_FILE = "transcribe.json"
export const TRANSCRIBE_TIMEOUT_MS = 60_000

export interface TranscribeConfig {
  apiKey?: string
}

export interface TranscribeAudioOptions {
  apiKey: string
  audio: Uint8Array
  model?: string
  language?: string
  fetchImpl?: typeof fetch
  signal?: AbortSignal
}

function configPath(agentDir: string): string {
  return join(agentDir, TRANSCRIBE_CONFIG_FILE)
}

export function readTranscribeConfig(agentDir: string): TranscribeConfig {
  try {
    const bruto = JSON.parse(readFileSync(configPath(agentDir), "utf8")) as unknown
    if (typeof bruto !== "object" || bruto === null) return {}
    const apiKey = (bruto as Record<string, unknown>).apiKey
    return typeof apiKey === "string" && apiKey.trim() !== "" ? { apiKey: apiKey.trim() } : {}
  } catch {
    return {}
  }
}

export function writeTranscribeConfig(agentDir: string, config: TranscribeConfig): void {
  mkdirSync(agentDir, { recursive: true })
  const caminho = configPath(agentDir)
  const conteudo = `${JSON.stringify(config, null, 2)}\n`
  writeFileSync(caminho, conteudo, { mode: 0o600 })
  // `mode` só vale na criação; garante 0600 também ao sobrescrever.
  chmodSync(caminho, 0o600)
}

export function clearTranscribeConfig(agentDir: string): void {
  rmSync(configPath(agentDir), { force: true })
}

/** A chave salva tem prioridade sobre `OPENROUTER_API_KEY` do ambiente. */
export function resolveApiKey(
  agentDir: string,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  const salva = readTranscribeConfig(agentDir).apiKey
  if (salva) return salva
  const ambiente = env.OPENROUTER_API_KEY?.trim()
  return ambiente ? ambiente : undefined
}

/**
 * Remove `<|speaker:N|>` e cues entre colchetes (`[laughter]`, `[typing sound]`)
 * que o modelo Pro insere no texto, e normaliza espaços.
 */
export function cleanTranscript(text: string): string {
  return text
    .replace(/<\|speaker:\d+\|>/g, " ")
    .replace(/\[[^\[\]\n]{1,100}\]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

export function parseTranscription(payload: unknown): string {
  const text =
    typeof payload === "object" && payload !== null
      ? (payload as Record<string, unknown>).text
      : undefined
  if (typeof text !== "string") throw new Error("Resposta de transcrição sem texto.")
  const limpo = cleanTranscript(text)
  if (!limpo) throw new Error("Nenhuma fala reconhecida no áudio.")
  return limpo
}

function detalheErro(body: string): string {
  try {
    const json = JSON.parse(body) as { error?: { message?: unknown } }
    const mensagem = json?.error?.message
    if (typeof mensagem === "string" && mensagem.trim() !== "") return mensagem.trim().slice(0, 200)
  } catch {}
  return body.trim().slice(0, 200)
}

export function formatTranscribeError(status: number, body: string): string {
  if (status === 401) return "Chave do OpenRouter inválida. Rode /transcribe para configurar."
  if (status === 402) return "Conta do OpenRouter sem créditos suficientes."
  if (status === 403) return "Acesso bloqueado pelo OpenRouter (chave desativada ou limite)."
  if (status === 404) return "Modelo de transcrição indisponível no OpenRouter."
  if (status === 429) {
    return "Limite do modelo gratuito atingido (50 req/dia, ou 1000/dia com US$10 em créditos). Tente mais tarde."
  }
  if (status === 502) return "Falha temporária no provedor de transcrição."
  const detalhe = detalheErro(body)
  return detalhe ? `HTTP ${status}: ${detalhe}` : `HTTP ${status}`
}

export async function transcribeAudio(options: TranscribeAudioOptions): Promise<string> {
  const form = new FormData()
  form.append("model", options.model ?? TRANSCRIBE_MODEL)
  form.append("language", options.language ?? TRANSCRIBE_LANGUAGE)
  form.append("file", new Blob([new Uint8Array(options.audio)], { type: "audio/wav" }), "audio.wav")

  const fetchImpl = options.fetchImpl ?? fetch
  const resposta = await fetchImpl(TRANSCRIBE_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${options.apiKey}` },
    body: form,
    signal: options.signal ?? AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS),
  })
  const corpo = await resposta.text()
  if (!resposta.ok) throw new Error(formatTranscribeError(resposta.status, corpo))
  let payload: unknown
  try {
    payload = JSON.parse(corpo)
  } catch {
    throw new Error("Resposta inválida do OpenRouter.")
  }
  return parseTranscription(payload)
}
