import { closeSync, openSync, readSync, statSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { replaceControlCharacters, stripTerminalSequences } from "@earendil-works/pi-tui";

export type TranscriptKind = "user" | "assistant" | "tool" | "system";

export interface TranscriptEntry {
  kind: TranscriptKind;
  text: string;
  isError?: boolean;
}

export interface TranscriptReaderState {
  file: string;
  initialized: boolean;
  offset: number;
  remainder: string;
  decoder: StringDecoder;
  entries: TranscriptEntry[];
  version: number;
  missing: boolean;
}

export const MAX_TRANSCRIPT_ENTRIES = 200;
export const MAX_TRANSCRIPT_TAIL_BYTES = 256 * 1024;
export const MAX_TRANSCRIPT_READ_BYTES = 512 * 1024;
const MAX_TOOL_PREVIEW_LINES = 3;
const MAX_TOOL_PREVIEW_CHARS = 180;

export function createTranscriptReader(file: string): TranscriptReaderState {
  return {
    file,
    initialized: false,
    offset: 0,
    remainder: "",
    decoder: new StringDecoder("utf8"),
    entries: [],
    version: 0,
    missing: false,
  };
}

export function sanitizeDisplayText(text: string): string {
  return stripTerminalSequences(text)
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => replaceControlCharacters(line))
    .join("\n")
    .trim();
}

export function truncatePlain(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  if (maxChars <= 1) return "…".slice(0, Math.max(0, maxChars));
  return `${text.slice(0, maxChars - 1)}…`;
}

function compactLine(text: string, maxChars: number): string {
  return truncatePlain(sanitizeDisplayText(text).replace(/\s+/g, " ").trim(), maxChars);
}

function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const value = block as Record<string, unknown>;
    if (value.type === "text" && typeof value.text === "string") parts.push(value.text);
    else if (value.type === "image") parts.push("[imagem]");
  }
  return parts.join("\n");
}

function toolArgsPreview(args: unknown): string {
  if (!args || typeof args !== "object") return "";
  const record = args as Record<string, unknown>;
  for (const key of ["command", "path", "file", "file_path", "pattern", "query", "url"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return compactLine(value, 160);
  }
  try {
    return compactLine(JSON.stringify(args), 160);
  } catch {
    return "";
  }
}

function formatToolCall(block: Record<string, unknown>): string {
  const name = typeof block.name === "string" && block.name.trim() ? block.name.trim() : "tool";
  const args = toolArgsPreview(block.arguments);
  return `⚙ ${name}${args ? ` · ${args}` : ""}`;
}

function previewToolResult(text: string): string {
  const clean = sanitizeDisplayText(text);
  if (!clean) return "";
  const lines = clean.split("\n").filter((line) => line.trim() !== "");
  const shown = lines
    .slice(0, MAX_TOOL_PREVIEW_LINES)
    .map((line) => truncatePlain(line.trim(), MAX_TOOL_PREVIEW_CHARS));
  if (lines.length > MAX_TOOL_PREVIEW_LINES) {
    shown.push(`… +${lines.length - MAX_TOOL_PREVIEW_LINES} linhas`);
  }
  return shown.join("\n");
}

export function formatSessionEntry(raw: unknown): TranscriptEntry | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const entry = raw as Record<string, unknown>;
  if (entry.type === "compaction" || entry.type === "branch_summary") {
    const summary = typeof entry.summary === "string" ? sanitizeDisplayText(entry.summary) : "";
    if (!summary) return null;
    return {
      kind: "system",
      text: `${entry.type === "compaction" ? "compactação" : "resumo"}: ${compactLine(summary, 400)}`,
    };
  }
  if (entry.type !== "message") return null;
  const message = entry.message;
  if (!message || typeof message !== "object" || Array.isArray(message)) return null;
  const msg = message as Record<string, unknown>;
  const role = msg.role;

  if (role === "user") {
    const text = sanitizeDisplayText(extractText(msg.content));
    return text ? { kind: "user", text } : null;
  }

  if (role === "toolResult") {
    const name = typeof msg.toolName === "string" && msg.toolName.trim() ? msg.toolName.trim() : "tool";
    const isError = msg.isError === true;
    const preview = previewToolResult(extractText(msg.content));
    const header = `↳ ${name} · ${isError ? "erro" : "ok"}`;
    return {
      kind: "tool",
      text: preview ? `${header}\n${preview}` : header,
      ...(isError ? { isError: true } : {}),
    };
  }

  if (role === "assistant") {
    const content = msg.content;
    const parts: string[] = [];
    if (typeof content === "string") {
      const text = sanitizeDisplayText(content);
      if (text) parts.push(text);
    } else if (Array.isArray(content)) {
      for (const block of content) {
        if (!block || typeof block !== "object") continue;
        const b = block as Record<string, unknown>;
        if (b.type === "text" && typeof b.text === "string") {
          const text = sanitizeDisplayText(b.text);
          if (text) parts.push(text);
        } else if (b.type === "toolCall") {
          parts.push(formatToolCall(b));
        } else if (b.type === "image") {
          parts.push("[imagem]");
        }
      }
    }
    if (parts.length === 0) {
      if (msg.stopReason === "error" && typeof msg.errorMessage === "string" && msg.errorMessage.trim()) {
        return { kind: "system", text: `erro: ${sanitizeDisplayText(msg.errorMessage)}`, isError: true };
      }
      return null;
    }
    return { kind: "assistant", text: parts.join("\n") };
  }

  return null;
}

export function readTranscript(reader: TranscriptReaderState): boolean {
  let size: number;
  try {
    size = statSync(reader.file).size;
  } catch {
    if (!reader.missing) {
      reader.missing = true;
      reader.version += 1;
      return true;
    }
    return false;
  }

  let changed = false;
  if (reader.missing) {
    reader.missing = false;
    changed = true;
  }

  if (reader.initialized && size < reader.offset) {
    reader.initialized = false;
    reader.entries = [];
    reader.remainder = "";
    reader.decoder = new StringDecoder("utf8");
    changed = true;
  }

  if (!reader.initialized) {
    let start = 0;
    const begin = Math.max(0, size - MAX_TRANSCRIPT_TAIL_BYTES);
    if (begin > 0) {
      let fd: number | undefined;
      try {
        fd = openSync(reader.file, "r");
        const probe = Buffer.allocUnsafe(size - begin);
        const n = readSync(fd, probe, 0, probe.length, begin);
        const newline = probe.subarray(0, n).indexOf(0x0a);
        start = newline >= 0 ? begin + newline + 1 : size;
      } catch {
        start = size;
      } finally {
        if (fd !== undefined) {
          try {
            closeSync(fd);
          } catch {}
        }
      }
    }
    reader.offset = start;
    reader.remainder = "";
    reader.decoder = new StringDecoder("utf8");
    reader.entries = [];
    reader.initialized = true;
    changed = true;
  }

  const remaining = size - reader.offset;
  if (remaining > 0) {
    const readLen = Math.min(remaining, MAX_TRANSCRIPT_READ_BYTES);
    const buf = Buffer.allocUnsafe(readLen);
    let fd: number | undefined;
    let bytes = 0;
    try {
      fd = openSync(reader.file, "r");
      bytes = readSync(fd, buf, 0, readLen, reader.offset);
    } catch {
      if (!reader.missing) {
        reader.missing = true;
        reader.version += 1;
        return true;
      }
      return changed;
    } finally {
      if (fd !== undefined) {
        try {
          closeSync(fd);
        } catch {}
      }
    }
    if (bytes > 0) {
      reader.offset += bytes;
      const text = reader.remainder + reader.decoder.write(buf.subarray(0, bytes));
      const lines = text.split("\n");
      reader.remainder = lines.pop() ?? "";
      for (const raw of lines) {
        const line = raw.trim();
        if (!line) continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          continue;
        }
        const entry = formatSessionEntry(parsed);
        if (!entry) continue;
        reader.entries.push(entry);
        if (reader.entries.length > MAX_TRANSCRIPT_ENTRIES) {
          reader.entries.splice(0, reader.entries.length - MAX_TRANSCRIPT_ENTRIES);
        }
        changed = true;
      }
    }
  }

  if (changed) reader.version += 1;
  return changed;
}

export function formatPanelElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}
