import { Input, Key, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import {
  classifyStatus,
  type StatusSnapshot,
  type SubagentStatusState,
} from "./status.ts";
import type { SubagentActivityState } from "./activity.ts";
import {
  createTranscriptReader,
  formatPanelElapsed,
  readTranscript,
  sanitizeDisplayText,
  type TranscriptEntry,
  type TranscriptReaderState,
} from "./panel-core.ts";

export interface SubagentPanelTheme {
  fg(color: string, text: string): string;
  bold(text: string): string;
}

export interface SubagentPanelTui {
  requestRender(): void;
  terminal?: { rows?: number };
}

export interface SubagentPanelItem {
  id: string;
  name: string;
  agent?: string;
  cli?: string;
  task: string;
  startTime: number;
  sessionFile: string;
  statusState: SubagentStatusState;
  activity?: SubagentActivityState;
  activityRead?: { ok: boolean; reason?: string; error?: string };
  stopRequested: boolean;
  screenOutput?: string;
  native?: boolean;
}

export interface SubagentPanelController {
  list(): SubagentPanelItem[];
  sendMessage(id: string, message: string): { ok: true } | { error: string };
  stop(id: string): boolean;
  openChat?: (id: string) => { ok: true } | { error: string };
}

interface PanelEntry extends SubagentPanelItem {
  running: boolean;
  ended?: "finished" | "stopped";
  finishedAt?: number;
  screenVersion: number;
}

interface ViewState {
  follow: boolean;
  scrollTop: number;
}

interface TranscriptCache {
  key: string;
  width: number;
  lines: string[];
}

const PANEL_REFRESH_MS = 300;
const MAX_LIST_ROWS = 6;
export const MAX_PANEL_HISTORY = 20;

function pushLine(lines: string[], width: number, text: string): void {
  lines.push(truncateToWidth(text, width));
}

function statusIcon(theme: SubagentPanelTheme, snapshot: StatusSnapshot, entry: PanelEntry): string {
  if (!entry.running) return entry.ended === "stopped" ? theme.fg("warning", "■") : theme.fg("dim", "○");
  if (entry.stopRequested) return theme.fg("warning", "◐");
  switch (snapshot.kind) {
    case "active":
    case "running":
      return theme.fg("accent", "⟳");
    case "stalled":
      return theme.fg("error", "⟳");
    case "waiting":
    case "starting":
    default:
      return theme.fg("dim", "○");
  }
}

function statusLabel(snapshot: StatusSnapshot, entry: PanelEntry, now: number): string {
  if (!entry.running) return entry.ended === "stopped" ? "parado" : "finalizado";
  if (entry.stopRequested) return "parando…";
  if (entry.cli === "claude") {
    return `rodando ${formatPanelElapsed(Math.max(0, now - entry.startTime))}`;
  }
  if (snapshot.kind === "active") {
    const label = snapshot.activityLabel ?? snapshot.activeScope;
    const duration = snapshot.activeDurationText ? ` ${snapshot.activeDurationText}` : "";
    return label ? `ativa · ${label}${duration}` : "ativa";
  }
  if (snapshot.kind === "waiting") {
    const duration = snapshot.waitingDurationText ? ` ${snapshot.waitingDurationText}` : "";
    const label = snapshot.statusLabel ? ` · ${snapshot.statusLabel}` : "";
    return `aguardando${duration}${label}`;
  }
  if (snapshot.kind === "stalled") {
    const label = snapshot.statusLabel ? ` · ${snapshot.statusLabel}` : "";
    const duration = snapshot.snapshotProblemText ? ` ${snapshot.snapshotProblemText}` : "";
    return `stalled${label}${duration}`;
  }
  if (snapshot.kind === "running") return `rodando ${snapshot.elapsedText}`;
  return "iniciando";
}

function statusDetail(
  snapshot: StatusSnapshot,
  entry: PanelEntry,
  now: number,
): string {
  const parts = [statusLabel(snapshot, entry, now)];
  if (entry.running && entry.activity?.turnIndex != null) parts.push(`turno ${entry.activity.turnIndex + 1}`);
  if (entry.running && entry.activity && entry.cli !== "claude") {
    const age = Math.max(0, now - entry.activity.updatedAt);
    parts.push(`atualizado há ${Math.floor(age / 1000)}s`);
  }
  return parts.join(" · ");
}

function agentTag(entry: PanelEntry): string | undefined {
  return entry.agent ? ` (${entry.agent})` : undefined;
}

function wrappedTranscriptLines(
  entries: TranscriptEntry[],
  width: number,
  theme: SubagentPanelTheme,
): string[] {
  const lines: string[] = [];
  for (const entry of entries) {
    const icon =
      entry.kind === "user"
        ? "› "
        : entry.kind === "assistant"
          ? "• "
          : "  ";
    const iconColor = entry.kind === "user" || entry.kind === "assistant" ? "accent" : "dim";
    const bodyColor =
      entry.isError
        ? "error"
        : entry.kind === "assistant"
          ? "text"
          : entry.kind === "user"
            ? "text"
            : entry.kind === "system"
              ? "muted"
              : "dim";
    const prefixWidth = visibleWidth(icon);
    const contentWidth = Math.max(1, width - prefixWidth);
    const rawLines = entry.text.split("\n");
    let first = true;
    for (const raw of rawLines) {
      const chunks = raw.length === 0 ? [""] : wrapTextWithAnsi(raw, contentWidth);
      for (const chunk of chunks) {
        const prefix = first ? theme.fg(iconColor, icon) : " ".repeat(prefixWidth);
        const body = chunk ? theme.fg(bodyColor, chunk) : "";
        lines.push(truncateToWidth(`${prefix}${body}`, width));
        first = false;
      }
    }
  }
  return lines;
}

export class SubagentPanel {
  private readonly tui: SubagentPanelTui;
  private readonly theme: SubagentPanelTheme;
  private readonly controller: SubagentPanelController;
  private readonly done: (value?: unknown) => void;
  private readonly entries = new Map<string, PanelEntry>();
  private readonly readers = new Map<string, TranscriptReaderState>();
  private readonly views = new Map<string, ViewState>();
  private readonly transcriptCache = new Map<string, TranscriptCache>();
  private readonly input: Input;
  private selectedId: string | undefined;
  private composing = false;
  private notice: string | undefined;
  private noticeError = false;
  private noticeExpiresAt = 0;
  private lastTranscriptHeight = 10;
  private lastTranscriptMaxScroll = 0;
  private lastTick = 0;
  private timer: ReturnType<typeof setInterval> | undefined;
  private disposed = false;

  constructor(
    tui: SubagentPanelTui,
    theme: SubagentPanelTheme,
    controller: SubagentPanelController,
    done: (value?: unknown) => void,
    initialId?: string,
  ) {
    this.tui = tui;
    this.theme = theme;
    this.controller = controller;
    this.done = done;
    this.input = new Input({ prompt: " mensagem › ", placeholder: "digite a mensagem…" });
    this.syncEntries();
    if (initialId && this.entries.has(initialId)) {
      this.selectedId = initialId;
    } else {
      this.ensureSelection();
    }
    this.refreshSelectedTranscript();
    this.lastTick = this.tickValue();
    this.timer = setInterval(() => this.onTick(), PANEL_REFRESH_MS);
    this.timer.unref?.();
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    this.transcriptCache.clear();
  }

  private tickValue(): number {
    const anyRunning = Array.from(this.entries.values()).some((entry) => entry.running);
    return anyRunning ? Math.floor(Date.now() / 1000) : 0;
  }

  private onTick(): void {
    if (this.disposed) return;
    let changed = this.syncEntries();
    if (this.notice && Date.now() >= this.noticeExpiresAt) {
      this.notice = undefined;
      changed = true;
    }
    if (this.refreshSelectedTranscript()) changed = true;
    const tick = this.tickValue();
    if (changed || tick !== this.lastTick) {
      this.lastTick = tick;
      this.tui.requestRender();
    }
  }

  private syncEntries(): boolean {
    const live = this.controller.list();
    const liveById = new Map(live.map((item) => [item.id, item]));
    const now = Date.now();
    let changed = false;

    for (const item of live) {
      const prev = this.entries.get(item.id);
      if (!prev) {
        this.entries.set(item.id, {
          ...item,
          running: true,
          screenVersion: 0,
        });
        changed = true;
        continue;
      }
      const screenChanged = prev.screenOutput !== item.screenOutput;
      const statusChanged =
        prev.statusState !== item.statusState ||
        prev.activity !== item.activity ||
        prev.activityRead !== item.activityRead ||
        prev.stopRequested !== item.stopRequested ||
        !prev.running;
      if (screenChanged) prev.screenVersion += 1;
      Object.assign(prev, item, { running: true, ended: undefined, finishedAt: undefined });
      if (screenChanged || statusChanged) changed = true;
    }

    for (const entry of this.entries.values()) {
      if (entry.running && !liveById.has(entry.id)) {
        entry.running = false;
        entry.ended = entry.stopRequested ? "stopped" : "finished";
        entry.finishedAt = now;
        changed = true;
      }
    }

    const finished = Array.from(this.entries.values()).filter((entry) => !entry.running);
    let excess = finished.length - MAX_PANEL_HISTORY;
    for (const entry of finished) {
      if (excess <= 0) break;
      if (entry.id === this.selectedId) continue;
      this.entries.delete(entry.id);
      this.readers.delete(entry.id);
      this.views.delete(entry.id);
      this.transcriptCache.delete(entry.id);
      excess -= 1;
      changed = true;
    }

    return changed;
  }

  private ensureSelection(): PanelEntry | undefined {
    const entries = Array.from(this.entries.values());
    if (entries.length === 0) {
      this.selectedId = undefined;
      return undefined;
    }
    let selected = entries.find((entry) => entry.id === this.selectedId);
    if (!selected) {
      selected = [...entries].reverse().find((entry) => entry.running) ?? entries[entries.length - 1];
      this.selectedId = selected?.id;
    }
    return selected;
  }

  private getView(id: string): ViewState {
    let view = this.views.get(id);
    if (!view) {
      view = { follow: true, scrollTop: 0 };
      this.views.set(id, view);
    }
    return view;
  }

  private getReader(entry: PanelEntry): TranscriptReaderState {
    let reader = this.readers.get(entry.id);
    if (!reader) {
      reader = createTranscriptReader(entry.sessionFile);
      this.readers.set(entry.id, reader);
    }
    return reader;
  }

  private refreshSelectedTranscript(): boolean {
    const selected = this.ensureSelection();
    if (!selected || selected.cli === "claude") return false;
    return readTranscript(this.getReader(selected));
  }

  private getTranscriptLines(entry: PanelEntry, width: number): string[] {
    if (entry.cli === "claude") {
      const raw = sanitizeDisplayText(entry.screenOutput ?? "");
      const key = `claude:${entry.screenVersion}`;
      const cached = this.transcriptCache.get(entry.id);
      if (cached && cached.key === key && cached.width === width) return cached.lines;
      const entries: TranscriptEntry[] = raw
        ? raw.split("\n").filter((line) => line.trim() !== "").map((text) => ({ kind: "tool", text }))
        : [];
      const lines = wrappedTranscriptLines(entries, width, this.theme);
      this.transcriptCache.set(entry.id, { key, width, lines });
      return lines;
    }
    const reader = this.getReader(entry);
    readTranscript(reader);
    const key = `pi:${reader.version}`;
    const cached = this.transcriptCache.get(entry.id);
    if (cached && cached.key === key && cached.width === width) return cached.lines;
    const lines = wrappedTranscriptLines(reader.entries, width, this.theme);
    this.transcriptCache.set(entry.id, { key, width, lines });
    return lines;
  }

  private setNotice(text: string, isError = false): void {
    this.notice = text;
    this.noticeError = isError;
    this.noticeExpiresAt = Date.now() + 4000;
  }

  private openComposer(entry: PanelEntry): void {
    if (!entry.running) {
      this.setNotice("Subagente já terminou; use subagent_message no chat para retomar.", false);
      this.tui.requestRender();
      return;
    }
    if (entry.stopRequested) {
      this.setNotice("Subagente está parando…", false);
      this.tui.requestRender();
      return;
    }
    this.composing = true;
    this.input.focused = true;
    this.input.setValue("");
    this.notice = undefined;
    this.tui.requestRender();
  }

  private closeComposer(): void {
    this.composing = false;
    this.input.focused = false;
    this.input.setValue("");
    this.tui.requestRender();
  }

  private submitMessage(selected: PanelEntry | undefined): void {
    const text = this.input.getValue().trim();
    if (!text) return;
    if (!selected?.running) {
      this.setNotice("Subagente já terminou; use subagent_message no chat para retomar.", true);
      this.closeComposer();
      return;
    }
    const result = this.controller.sendMessage(selected.id, text);
    if ("error" in result) {
      this.setNotice(result.error, true);
      this.tui.requestRender();
      return;
    }
    this.composing = false;
    this.input.focused = false;
    this.input.setValue("");
    this.setNotice(`Mensagem enviada para ${selected.name}.`, false);
    this.tui.requestRender();
  }

  private stopSelected(selected: PanelEntry): void {
    if (!selected.running) {
      this.setNotice("Subagente já terminou.", false);
      return;
    }
    if (selected.stopRequested) return;
    if (this.controller.stop(selected.id)) {
      selected.stopRequested = true;
      this.setNotice(`Parando ${selected.name}…`, false);
    } else {
      this.setNotice("Não foi possível parar o subagente.", true);
    }
    this.tui.requestRender();
  }

  private openChatSelected(selected: PanelEntry): void {
    if (!selected.running) {
      this.setNotice("Subagente já terminou.", false);
    } else if (!selected.native) {
      this.setNotice("Chat nativo indisponível: subagente em modo headless.", false);
    } else if (!this.controller.openChat) {
      this.setNotice("Chat nativo indisponível neste contexto.", false);
    } else {
      const result = this.controller.openChat(selected.id);
      if ("error" in result) this.setNotice(result.error, true);
      else this.setNotice(`Chat nativo aberto para ${selected.name}.`, false);
    }
    this.tui.requestRender();
  }

  private scrollBy(id: string, direction: -1 | 1): void {
    const view = this.getView(id);
    const page = Math.max(1, this.lastTranscriptHeight - 1);
    const maxScroll = this.lastTranscriptMaxScroll;
    if (direction < 0) {
      const from = view.follow ? maxScroll : view.scrollTop;
      view.follow = false;
      view.scrollTop = Math.max(0, Math.min(maxScroll, from - page));
    } else {
      const from = view.follow ? maxScroll : view.scrollTop;
      const next = Math.min(maxScroll, from + page);
      view.scrollTop = next;
      if (next >= maxScroll) view.follow = true;
    }
    this.tui.requestRender();
  }

  handleInput(data: string): void {
    if (this.composing) {
      if (matchesKey(data, Key.escape)) {
        this.closeComposer();
        return;
      }
      if (matchesKey(data, Key.enter)) {
        this.submitMessage(this.ensureSelection());
        return;
      }
      this.input.handleInput(data);
      this.tui.requestRender();
      return;
    }

    if (matchesKey(data, Key.escape)) {
      this.done(undefined);
      return;
    }

    this.syncEntries();
    const selected = this.ensureSelection();
    if (!selected) return;
    const entries = Array.from(this.entries.values());
    const index = entries.findIndex((entry) => entry.id === selected.id);

    if (matchesKey(data, Key.up)) {
      if (index > 0) this.selectedId = entries[index - 1]!.id;
      this.ensureSelection();
      this.refreshSelectedTranscript();
      this.tui.requestRender();
      return;
    }
    if (matchesKey(data, Key.down)) {
      if (index < entries.length - 1) this.selectedId = entries[index + 1]!.id;
      this.ensureSelection();
      this.refreshSelectedTranscript();
      this.tui.requestRender();
      return;
    }
    if (matchesKey(data, Key.pageUp)) {
      this.scrollBy(selected.id, -1);
      return;
    }
    if (matchesKey(data, Key.pageDown)) {
      this.scrollBy(selected.id, 1);
      return;
    }
    if (matchesKey(data, Key.home)) {
      const view = this.getView(selected.id);
      view.follow = false;
      view.scrollTop = 0;
      this.tui.requestRender();
      return;
    }
    if (matchesKey(data, Key.end)) {
      const view = this.getView(selected.id);
      view.follow = true;
      view.scrollTop = this.lastTranscriptMaxScroll;
      this.tui.requestRender();
      return;
    }
    if (matchesKey(data, "m")) {
      this.openComposer(selected);
      return;
    }
    if (matchesKey(data, "k")) {
      this.stopSelected(selected);
      return;
    }
    if (matchesKey(data, Key.enter) || matchesKey(data, "a")) {
      this.openChatSelected(selected);
    }
  }

  render(width: number): string[] {
    const w = Math.max(1, width);
    const theme = this.theme;
    this.syncEntries();
    this.refreshSelectedTranscript();
    const selected = this.ensureSelection();
    const entries = Array.from(this.entries.values());
    const now = Date.now();
    const rows = Math.max(6, this.tui.terminal?.rows ?? 24);
    const maxHeight = Math.max(6, Math.min(Math.floor(rows * 0.85), Math.max(6, rows - 2)));
    const footerLines = this.composing ? 2 : 1;
    const lines: string[] = [];

    pushLine(lines, w, theme.fg("accent", "─".repeat(w)));

    if (entries.length === 0) {
      pushLine(lines, w, ` ${theme.bold("Subagents")} ${theme.fg("dim", "· 0 rodando · 0 total")}`);
      pushLine(lines, w, theme.fg("dim", " Nenhum subagente rodando."));
      pushLine(lines, w, "");
      pushLine(lines, w, theme.fg("dim", " Esc volta"));
      pushLine(lines, w, theme.fg("accent", "─".repeat(w)));
      return lines;
    }

    const running = entries.filter((entry) => entry.running).length;
    const contentBudget = Math.max(2, maxHeight - 5 - footerLines);
    const listMax = Math.max(1, Math.min(MAX_LIST_ROWS, entries.length, contentBudget - 2));
    const transcriptHeight = Math.max(1, contentBudget - listMax);
    const selectedIndex = Math.max(0, entries.findIndex((entry) => entry.id === selected?.id));
    const listStart = Math.max(0, Math.min(selectedIndex - Math.floor(listMax / 2), entries.length - listMax));
    const listEnd = Math.min(entries.length, listStart + listMax);
    const rangeInfo = entries.length > listMax ? ` · ${selectedIndex + 1}/${entries.length}` : "";

    pushLine(
      lines,
      w,
      ` ${theme.bold("Subagents")} ${theme.fg("dim", `· ${running} rodando · ${entries.length} total${rangeInfo}`)}`,
    );

    for (let i = listStart; i < listEnd; i++) {
      const entry = entries[i]!;
      const isSelected = entry.id === selected?.id;
      const snapshot = classifyStatus(entry.statusState, now);
      const elapsed = formatPanelElapsed(Math.max(0, (entry.finishedAt ?? now) - entry.startTime));
      const prefix = isSelected ? theme.fg("accent", "> ") : "  ";
      const name = theme.fg(isSelected ? "accent" : "text", entry.name);
      const tag = agentTag(entry) ? theme.fg("dim", agentTag(entry)!) : "";
      const status = theme.fg(entry.stopRequested ? "warning" : "dim", statusLabel(snapshot, entry, now));
      pushLine(lines, w, `${prefix}${statusIcon(theme, snapshot, entry)} ${theme.fg("dim", elapsed)} ${name}${tag} · ${status}`);
    }

    pushLine(lines, w, theme.fg("border", "─".repeat(w)));

    if (selected) {
      const snapshot = classifyStatus(selected.statusState, now);
      const tag = agentTag(selected) ? theme.fg("dim", agentTag(selected)!) : "";
      pushLine(
        lines,
        w,
        ` ${theme.bold(selected.name)}${tag} ${theme.fg("dim", `· ${statusDetail(snapshot, selected, now)}`)}`,
      );

      const transcript = this.getTranscriptLines(selected, w - 1);
      const view = this.getView(selected.id);
      const maxScroll = Math.max(0, transcript.length - transcriptHeight);
      this.lastTranscriptHeight = transcriptHeight;
      this.lastTranscriptMaxScroll = maxScroll;
      const scrollTop = view.follow ? maxScroll : Math.max(0, Math.min(maxScroll, view.scrollTop));
      view.scrollTop = scrollTop;

      const visible = transcript.slice(scrollTop, scrollTop + transcriptHeight);
      if (visible.length === 0) {
        const emptyMessage = selected.cli === "claude"
          ? " (aguardando saída do processo…)"
          : selected.running
            ? " (sessão ainda sem mensagens)"
            : " (sem transcript)";
        pushLine(lines, w, theme.fg("dim", emptyMessage));
        for (let i = 1; i < transcriptHeight; i++) pushLine(lines, w, "");
      } else {
        for (const line of visible) pushLine(lines, w, ` ${line}`);
        for (let i = visible.length; i < transcriptHeight; i++) pushLine(lines, w, "");
      }
    } else {
      for (let i = 0; i < transcriptHeight; i++) pushLine(lines, w, "");
    }

    if (this.composing) {
      for (const line of this.input.render(w)) pushLine(lines, w, line);
      const hint = this.notice
        ? this.theme.fg(
            this.noticeError ? "error" : "success",
            ` ${this.notice} · Enter envia · Esc cancela`,
          )
        : this.theme.fg("dim", " Enter envia · Esc cancela");
      pushLine(lines, w, hint);
    } else if (this.notice) {
      pushLine(lines, w, theme.fg(this.noticeError ? "error" : "success", ` ${this.notice}`));
    } else {
      const canMessage = !!selected?.running && !selected.stopRequested;
      const canStop = !!selected?.running && !selected.stopRequested;
      const canOpenChat = !!selected?.running && !!selected.native && !!this.controller.openChat;
      const hints = ` ↑↓ subagente · PgUp/PgDn rola · ${canOpenChat ? "Enter/a chat nativo · " : ""}${canMessage ? "m mensagem · " : ""}${canStop ? "k parar · " : ""}Esc volta`;
      pushLine(lines, w, theme.fg("dim", hints));
    }

    pushLine(lines, w, theme.fg("accent", "─".repeat(w)));
    return lines;
  }

  invalidate(): void {
    this.transcriptCache.clear();
  }
}
