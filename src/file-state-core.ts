import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";

export interface FileReadRecord {
  hash: string;
  readAt: number;
}

export type FileStateSnapshot = Record<string, FileReadRecord>;

export function normalizeToolPath(path: string, cwd: string): string {
  const raw = path.startsWith("@") ? path.slice(1) : path;
  return resolve(cwd, raw);
}

export function readFileHash(absPath: string): string | null {
  try {
    const st = statSync(absPath);
    if (!st.isFile()) return null;
    return createHash("sha256").update(readFileSync(absPath)).digest("hex");
  } catch {
    return null;
  }
}

export class FileStateTracker {
  private files = new Map<string, FileReadRecord>();

  recordRead(path: string, cwd: string): void {
    const abs = normalizeToolPath(path, cwd);
    const hash = readFileHash(abs);
    if (hash !== null) this.files.set(abs, { hash, readAt: Date.now() });
  }

  recordWrite(path: string, cwd: string): void {
    const abs = normalizeToolPath(path, cwd);
    const hash = readFileHash(abs);
    if (hash === null) this.files.delete(abs);
    else this.files.set(abs, { hash, readAt: Date.now() });
  }

  hasRead(path: string, cwd: string): boolean {
    return this.files.has(normalizeToolPath(path, cwd));
  }

  checkEdit(path: string, cwd: string): { ok: true } | { ok: false; reason: string } {
    const abs = normalizeToolPath(path, cwd);
    const record = this.files.get(abs);
    if (!record) {
      return {
        ok: false,
        reason: "File has not been read yet. Read it first before writing to it.",
      };
    }
    const current = readFileHash(abs);
    if (current === null || current !== record.hash) {
      return {
        ok: false,
        reason: "File has been modified since it was last read. Re-read it before editing.",
      };
    }
    return { ok: true };
  }

  checkWrite(path: string, cwd: string): { ok: true } | { ok: false; reason: string } {
    const abs = normalizeToolPath(path, cwd);
    const current = readFileHash(abs);
    if (current === null) return { ok: true }; // new file
    return this.checkEdit(path, cwd);
  }

  snapshot(): FileStateSnapshot {
    const out: FileStateSnapshot = {};
    for (const [path, record] of this.files) out[path] = { ...record };
    return out;
  }

  restore(snapshot: FileStateSnapshot | undefined): void {
    this.files.clear();
    if (!snapshot) return;
    for (const [path, record] of Object.entries(snapshot)) {
      if (record && typeof record.hash === "string") {
        this.files.set(path, { hash: record.hash, readAt: Number(record.readAt) || Date.now() });
      }
    }
  }
}
