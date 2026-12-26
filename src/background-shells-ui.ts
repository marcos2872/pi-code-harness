import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Key, matchesKey, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import {
  BackgroundShellStore,
  formatShellDuration,
  formatShellLabel,
  formatShellStatus,
  sanitizeShellOutput,
  type BackgroundShellEntry,
} from "./background-shells.ts";

export const BACKGROUND_SHELLS_WIDGET_KEY = "pi-code.background-shells";
const PANEL_REFRESH_MS = 250;
const MAX_LIST_ROWS = 6;

interface UiTheme {
  fg(color: string, text: string): string;
  bold(text: string): string;
}

interface TuiLike {
  requestRender(): void;
  terminal?: { rows?: number };
}

interface ShellViewState {
  follow: boolean;
  scrollTop: number;
}

interface LogCacheEntry {
  outputVersion: number;
  width: number;
  lines: string[];
}

function pushLine(lines: string[], width: number, text: string): void {
  lines.push(truncateToWidth(text, width));
}

function shellIcon(theme: UiTheme, entry: BackgroundShellEntry): string {
  if (entry.status === "running") {
    return entry.stopRequested ? theme.fg("warning", "◐") : theme.fg("accent", "●");
  }
  if (entry.status === "completed") return theme.fg("success", "✓");
  if (entry.status === "failed") return theme.fg("error", "✗");
  if (entry.status === "timed_out") return theme.fg("warning", "⏱");
  return theme.fg("warning", "■");
}

export class BackgroundShellsWidget {
  private readonly store: BackgroundShellStore;
  private readonly theme: UiTheme;
  private readonly onOpen: () => void;

  constructor(store: BackgroundShellStore, theme: UiTheme, onOpen: () => void) {
    this.store = store;
    this.theme = theme;
    this.onOpen = onOpen;
  }

  render(width: number): string[] {
    const count = this.store.runningCount();
    if (count === 0) return [];
    const label = count === 1 ? "shell em segundo plano" : "shells em segundo plano";
    const line = ` ${this.theme.fg("accent", "●")} ${this.theme.fg("accent", String(count))} ${label} ${this.theme.fg("dim", "· clique ou /bg para logs")}`;
    return [truncateToWidth(line, Math.max(1, width))];
  }

  handleMouse(event: any): { handled: true } | undefined {
    if (event?.type !== "click" || event?.button !== "left") return undefined;
    this.onOpen();
    return { handled: true };
  }

  invalidate(): void {}
}

export class BackgroundShellsPanel {
  private readonly tui: TuiLike;
  private readonly theme: UiTheme;
  private readonly store: BackgroundShellStore;
  private readonly done: (value?: unknown) => void;
  private selectedId: string | undefined;
  private readonly views = new Map<string, ShellViewState>();
  private readonly logCache = new Map<string, LogCacheEntry>();
  private lastLogHeight = 10;
  private lastMaxScroll = 0;
  private lastStoreVersion: number;
  private lastTick: number;
  private timer: ReturnType<typeof setInterval> | undefined;
  private disposed = false;

  constructor(
    tui: TuiLike,
    theme: UiTheme,
    store: BackgroundShellStore,
    done: (value?: unknown) => void,
  ) {
    this.tui = tui;
    this.theme = theme;
    this.store = store;
    this.done = done;
    const entries = store.list();
    this.selectedId = entries.length > 0 ? entries[entries.length - 1]!.id : undefined;
    this.lastStoreVersion = store.version;
    this.lastTick = Math.floor(Date.now() / 1000);
    this.timer = setInterval(() => this.onTick(), PANEL_REFRESH_MS);
    this.timer.unref?.();
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  private onTick(): void {
    if (this.disposed) return;
    const tick = this.store.runningCount() > 0 ? Math.floor(Date.now() / 1000) : 0;
    const version = this.store.version;
    if (version === this.lastStoreVersion && tick === this.lastTick) return;
    this.lastStoreVersion = version;
    this.lastTick = tick;
    this.tui.requestRender();
  }

  private ensureSelection(entries: readonly BackgroundShellEntry[]): BackgroundShellEntry | undefined {
    let selected = entries.find((entry) => entry.id === this.selectedId);
    if (!selected && entries.length > 0) {
      selected = entries[entries.length - 1];
      this.selectedId = selected?.id;
    }
    return selected;
  }

  private getView(id: string): ShellViewState {
    let view = this.views.get(id);
    if (!view) {
      view = { follow: true, scrollTop: 0 };
      this.views.set(id, view);
    }
    return view;
  }

  private getLogLines(entry: BackgroundShellEntry, contentWidth: number): string[] {
    const width = Math.max(1, contentWidth);
    const cached = this.logCache.get(entry.id);
    if (cached && cached.outputVersion === entry.outputVersion && cached.width === width) {
      return cached.lines;
    }
    const lines: string[] = [];
    for (const line of sanitizeShellOutput(entry.output)) {
      if (!line) {
        lines.push("");
        continue;
      }
      const wrapped = wrapTextWithAnsi(line, width);
      if (wrapped.length === 0) lines.push("");
      else lines.push(...wrapped);
    }
    this.logCache.set(entry.id, { outputVersion: entry.outputVersion, width, lines });
    const liveIds = new Set(this.store.list().map((item) => item.id));
    for (const id of this.logCache.keys()) {
      if (!liveIds.has(id)) this.logCache.delete(id);
    }
    return lines;
  }

  private scrollBy(id: string, direction: -1 | 1): void {
    const view = this.getView(id);
    const page = Math.max(1, this.lastLogHeight - 1);
    const maxScroll = this.lastMaxScroll;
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
    const entries = this.store.list();
    if (matchesKey(data, Key.escape)) {
      this.done(undefined);
      return;
    }
    const selected = this.ensureSelection(entries);
    if (!selected) return;
    const index = entries.findIndex((entry) => entry.id === selected.id);

    if (matchesKey(data, Key.up)) {
      if (index > 0) this.selectedId = entries[index - 1]!.id;
      this.tui.requestRender();
      return;
    }
    if (matchesKey(data, Key.down)) {
      if (index < entries.length - 1) this.selectedId = entries[index + 1]!.id;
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
      view.scrollTop = this.lastMaxScroll;
      this.tui.requestRender();
      return;
    }
    if (matchesKey(data, "k")) {
      if (selected.status === "running" && !selected.stopRequested) {
        this.store.stop(selected.id);
      }
      this.tui.requestRender();
    }
  }

  render(width: number): string[] {
    const w = Math.max(1, width);
    const theme = this.theme;
    const entries = this.store.list();
    const selected = this.ensureSelection(entries);
    const now = Date.now();
    const rows = Math.max(6, this.tui.terminal?.rows ?? 24);
    const maxHeight = Math.max(6, Math.min(Math.floor(rows * 0.85), Math.max(6, rows - 2)));
    const lines: string[] = [];

    pushLine(lines, w, theme.fg("accent", "─".repeat(w)));

    if (entries.length === 0) {
      pushLine(lines, w, ` ${theme.bold("Shells em segundo plano")} ${theme.fg("dim", "· 0 rodando · 0 total")}`);
      pushLine(lines, w, theme.fg("dim", " Nenhum shell em segundo plano."));
      pushLine(lines, w, theme.fg("dim", " Esc volta"));
      pushLine(lines, w, theme.fg("accent", "─".repeat(w)));
      return lines;
    }

    const running = entries.filter((entry) => entry.status === "running").length;
    const contentBudget = Math.max(2, maxHeight - 6);
    const listMax = Math.max(1, Math.min(MAX_LIST_ROWS, entries.length, contentBudget - 2));
    const logHeight = Math.max(1, contentBudget - listMax);
    const selectedIndex = Math.max(0, entries.findIndex((entry) => entry.id === selected?.id));
    const listStart = Math.max(0, Math.min(selectedIndex - Math.floor(listMax / 2), entries.length - listMax));
    const listEnd = Math.min(entries.length, listStart + listMax);
    const rangeInfo = entries.length > listMax ? ` · ${selectedIndex + 1}/${entries.length}` : "";

    pushLine(
      lines,
      w,
      ` ${theme.bold("Shells em segundo plano")} ${theme.fg("dim", `· ${running} rodando · ${entries.length} total${rangeInfo}`)}`,
    );

    for (let i = listStart; i < listEnd; i++) {
      const entry = entries[i]!;
      const isSelected = entry.id === selected?.id;
      const elapsed = Math.max(0, (entry.finishedAt ?? now) - entry.startedAt);
      const prefix = isSelected ? theme.fg("accent", "> ") : "  ";
      const id = theme.fg(isSelected ? "accent" : "muted", entry.id);
      const time = theme.fg("dim", formatShellDuration(elapsed));
      const label = formatShellLabel(entry);
      const extra = entry.status === "running"
        ? entry.stopRequested
          ? ` ${theme.fg("warning", "· parando…")}`
          : ""
        : ` ${theme.fg("dim", `· ${formatShellStatus(entry)}`)}`;
      pushLine(lines, w, `${prefix}${shellIcon(theme, entry)} ${id} ${time} ${label}${extra}`);
    }

    pushLine(lines, w, theme.fg("border", "─".repeat(w)));

    if (selected) {
      const view = this.getView(selected.id);
      const outputLines = this.getLogLines(selected, w - 1);
      const maxScroll = Math.max(0, outputLines.length - logHeight);
      this.lastLogHeight = logHeight;
      this.lastMaxScroll = maxScroll;
      let scrollTop = view.follow ? maxScroll : Math.max(0, Math.min(maxScroll, view.scrollTop));
      view.scrollTop = scrollTop;
      const elapsed = Math.max(0, (selected.finishedAt ?? now) - selected.startedAt);
      const range = outputLines.length > logHeight
        ? ` · ${scrollTop + 1}-${Math.min(scrollTop + logHeight, outputLines.length)}/${outputLines.length}${view.follow ? " (seguindo)" : ""}`
        : "";
      pushLine(
        lines,
        w,
        ` ${theme.fg("accent", "$")} ${theme.fg("text", formatShellLabel(selected))} ${theme.fg("dim", `· ${formatShellStatus(selected)} · ${formatShellDuration(elapsed)}${range}`)}`,
      );
      const visible = outputLines.slice(scrollTop, scrollTop + logHeight);
      if (visible.length === 0) {
        pushLine(lines, w, theme.fg("dim", " (sem saída)"));
        for (let i = 1; i < logHeight; i++) pushLine(lines, w, "");
      } else {
        for (const line of visible) pushLine(lines, w, ` ${line}`);
        for (let i = visible.length; i < logHeight; i++) pushLine(lines, w, "");
      }
    } else {
      pushLine(lines, w, "");
    }

    const canStop = selected?.status === "running" && !selected.stopRequested;
    const hints = ` ↑↓ shell · PgUp/PgDn rola · ${canStop ? "k parar · " : ""}Esc volta`;
    pushLine(lines, w, theme.fg("dim", hints));
    pushLine(lines, w, theme.fg("accent", "─".repeat(w)));
    return lines;
  }

  invalidate(): void {
    this.logCache.clear();
  }
}

export function installBackgroundShellsUi(pi: ExtensionAPI, store: BackgroundShellStore): void {
  let latestCtx: ExtensionContext | undefined;
  let unsubscribe: (() => void) | undefined;
  let panelOpen = false;

  const cleanupKey = Symbol.for("pi-code/background-shells-ui-cleanup");
  const global = globalThis as any;
  if (typeof global[cleanupKey] === "function") {
    try {
      global[cleanupKey]();
    } catch {}
  }

  function cleanup(): void {
    if (unsubscribe) {
      unsubscribe();
      unsubscribe = undefined;
    }
    try {
      const ui: any = latestCtx?.ui;
      if (latestCtx?.hasUI && typeof ui?.setWidget === "function") {
        ui.setWidget(BACKGROUND_SHELLS_WIDGET_KEY, undefined);
      }
    } catch {}
    latestCtx = undefined;
    if (global[cleanupKey] === cleanup) delete global[cleanupKey];
  }
  global[cleanupKey] = cleanup;

  function updateWidget(): void {
    const ctx = latestCtx;
    if (!ctx?.hasUI) return;
    const ui: any = ctx.ui;
    if (!ui || typeof ui.setWidget !== "function") return;
    if (store.runningCount() === 0) {
      ui.setWidget(BACKGROUND_SHELLS_WIDGET_KEY, undefined);
      return;
    }
    ui.setWidget(
      BACKGROUND_SHELLS_WIDGET_KEY,
      (_tui: any, theme: any) =>
        new BackgroundShellsWidget(store, theme, () => {
          const current = latestCtx;
          if (current) void openPanel(current);
        }),
      { placement: "aboveEditor" },
    );
  }

  async function openPanel(ctx: ExtensionContext | undefined): Promise<void> {
    if (!ctx?.hasUI || panelOpen) return;
    const ui: any = ctx.ui;
    if (typeof ui?.custom !== "function") return;
    if (store.list().length === 0) {
      ui.notify?.("Nenhum shell em segundo plano.", "info");
      return;
    }
    panelOpen = true;
    try {
      await ui.custom(
        (tui: any, theme: any, _keybindings: any, done: (value?: unknown) => void) =>
          new BackgroundShellsPanel(tui, theme, store, done),
        {
          overlay: true,
          overlayOptions: { anchor: "center", width: "90%", maxHeight: "85%", margin: 1 },
        },
      );
    } catch (error) {
      ui.notify?.(
        `Falha ao abrir logs dos shells: ${error instanceof Error ? error.message : String(error)}`,
        "error",
      );
    } finally {
      panelOpen = false;
    }
  }

  if (typeof pi.on === "function") {
    pi.on("session_start", (_event, ctx) => {
      latestCtx = ctx;
      global[cleanupKey] = cleanup;
      if (unsubscribe) unsubscribe();
      unsubscribe = store.subscribe(() => updateWidget());
      updateWidget();
    });
    pi.on("session_shutdown", () => {
      cleanup();
    });
  }

  if (typeof pi.registerCommand === "function") {
    pi.registerCommand("bg", {
      description: "Abre os logs dos shells em segundo plano e permite parar um shell",
      handler: async (_args, ctx) => {
        latestCtx = ctx;
        await openPanel(ctx);
      },
    });
  }

  if (typeof pi.registerShortcut === "function") {
    pi.registerShortcut("ctrl+alt+b", {
      description: "Abre os logs dos shells em segundo plano",
      handler: async (ctx) => {
        latestCtx = ctx;
        await openPanel(ctx);
      },
    });
  }
}
