import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import {
  TRANSCRIBE_CONFIG_FILE,
  TRANSCRIBE_MODEL,
  TRANSCRIBE_URL,
  cleanTranscript,
  clearTranscribeConfig,
  formatTranscribeError,
  parseTranscription,
  readTranscribeConfig,
  resolveApiKey,
  transcribeAudio,
  writeTranscribeConfig,
} from "./transcribe.ts"

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "pi-transcribe-lib-"))
}

test("cleanTranscript remove speaker tags e cues e normaliza espaços", () => {
  assert.equal(
    cleanTranscript("<|speaker:0|>  Olá, tudo bem? [risos]  Vamos [typing sound] testar. "),
    "Olá, tudo bem? Vamos testar.",
  )
  assert.equal(cleanTranscript("<|speaker:0|>Oi.<|speaker:1|>Tchau."), "Oi. Tchau.")
  assert.equal(cleanTranscript("  texto normal com acentuação  "), "texto normal com acentuação")
  assert.equal(cleanTranscript("[música]"), "")
})

test("parseTranscription aceita texto, exige text e rejeita transcrição vazia", () => {
  assert.equal(
    parseTranscription({ text: "<|speaker:0|> Bom dia. [laughter] Tudo certo?" }),
    "Bom dia. Tudo certo?",
  )
  assert.throws(() => parseTranscription({}), /sem texto/)
  assert.throws(() => parseTranscription({ text: 42 }), /sem texto/)
  assert.throws(() => parseTranscription(null), /sem texto/)
  assert.throws(() => parseTranscription({ text: "<|speaker:0|> [silence]" }), /Nenhuma fala/)
})

test("formatTranscribeError traduz os erros comuns do OpenRouter", () => {
  assert.match(formatTranscribeError(401, ""), /Chave do OpenRouter inválida/)
  assert.match(formatTranscribeError(402, ""), /sem créditos/)
  assert.match(formatTranscribeError(403, ""), /Acesso bloqueado/)
  assert.match(formatTranscribeError(404, ""), /Modelo de transcrição indisponível/)
  assert.match(formatTranscribeError(429, ""), /Limite do modelo gratuito/)
  assert.match(formatTranscribeError(502, ""), /Falha temporária/)
  assert.equal(
    formatTranscribeError(500, JSON.stringify({ error: { message: "erro interno" } })),
    "HTTP 500: erro interno",
  )
  assert.equal(formatTranscribeError(418, "  body puro  "), "HTTP 418: body puro")
  assert.equal(formatTranscribeError(418, ""), "HTTP 418")
})

test("transcribeAudio envia multipart para o OpenRouter e limpa a resposta", async () => {
  const calls: Array<{ url: string; init: any }> = []
  const fakeFetch = (async (url: any, init: any) => {
    calls.push({ url: String(url), init })
    return new Response(
      JSON.stringify({ text: "<|speaker:0|> Olá [risos] mundo", usage: { cost: 0 } }),
      { status: 200 },
    )
  }) as unknown as typeof fetch
  const audio = new Uint8Array([0x52, 0x49, 0x46, 0x46])
  const texto = await transcribeAudio({ apiKey: "sk-or-test", audio, fetchImpl: fakeFetch })

  assert.equal(texto, "Olá mundo")
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, TRANSCRIBE_URL)
  assert.equal(calls[0].init.method, "POST")
  assert.equal(calls[0].init.headers.Authorization, "Bearer sk-or-test")
  assert.ok(calls[0].init.signal instanceof AbortSignal)
  const form = calls[0].init.body as FormData
  assert.equal(form.get("model"), TRANSCRIBE_MODEL)
  assert.equal(form.get("language"), "pt")
  const file = form.get("file") as File
  assert.equal(file.name, "audio.wav")
  assert.equal(file.size, audio.length)

  const customFetch = (async () => new Response(JSON.stringify({ text: "ok" }), { status: 200 })) as unknown as typeof fetch
  assert.equal(
    await transcribeAudio({
      apiKey: "k",
      audio,
      model: "outro/modelo",
      language: "en",
      fetchImpl: customFetch,
    }),
    "ok",
  )
})

test("transcribeAudio propaga erro HTTP, JSON inválido e resposta sem texto", async () => {
  const audio = new Uint8Array([1, 2, 3])
  const fetchFor = (body: string, status: number) =>
    (async () => new Response(body, { status })) as unknown as typeof fetch

  await assert.rejects(
    transcribeAudio({
      apiKey: "k",
      audio,
      fetchImpl: fetchFor(JSON.stringify({ error: { message: "rate" } }), 429),
    }),
    /Limite do modelo gratuito/,
  )
  await assert.rejects(
    transcribeAudio({ apiKey: "k", audio, fetchImpl: fetchFor("não é json", 200) }),
    /Resposta inválida/,
  )
  await assert.rejects(
    transcribeAudio({ apiKey: "k", audio, fetchImpl: fetchFor(JSON.stringify({}), 200) }),
    /sem texto/,
  )
})

test("config grava com 0600, tolera JSON inválido e resolve chave salva ou de ambiente", () => {
  const dir = tempDir()
  try {
    const path = join(dir, TRANSCRIBE_CONFIG_FILE)
    assert.deepEqual(readTranscribeConfig(dir), {})
    writeTranscribeConfig(dir, { apiKey: "  sk-or-salva  " })
    assert.equal(readFileSync(path, "utf8"), '{\n  "apiKey": "  sk-or-salva  "\n}\n')
    assert.equal(statSync(path).mode & 0o777, 0o600)
    assert.deepEqual(readTranscribeConfig(dir), { apiKey: "sk-or-salva" })

    writeFileSync(path, "{quebrado")
    assert.deepEqual(readTranscribeConfig(dir), {})
    writeFileSync(path, JSON.stringify({ apiKey: "   " }))
    assert.deepEqual(readTranscribeConfig(dir), {})
    writeFileSync(path, JSON.stringify({ apiKey: 123 }))
    assert.deepEqual(readTranscribeConfig(dir), {})
    writeFileSync(path, "null")
    assert.deepEqual(readTranscribeConfig(dir), {})

    writeTranscribeConfig(dir, { apiKey: "sk-or-2" })
    assert.equal(resolveApiKey(dir, { OPENROUTER_API_KEY: "sk-env" }), "sk-or-2")

    clearTranscribeConfig(dir)
    assert.equal(existsSync(path), false)
    clearTranscribeConfig(dir)
    assert.equal(resolveApiKey(dir, { OPENROUTER_API_KEY: "  sk-env  " }), "sk-env")
    assert.equal(resolveApiKey(dir, { OPENROUTER_API_KEY: "   " }), undefined)
    assert.equal(resolveApiKey(dir, {}), undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
