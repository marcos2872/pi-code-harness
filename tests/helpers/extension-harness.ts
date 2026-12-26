import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const DOWN = "\x1b[B";
export const UP = "\x1b[A";
export const ENTER = "\r";
export const ESCAPE = "\x1b";
export const SPACE = " ";

export const fakeTheme = {
  fg: (_color: string, text: string) => (text === undefined ? "" : String(text)),
  bold: (text: string) => (text === undefined ? "" : String(text)),
  bg: (_color: string, text: string) => (text === undefined ? "" : String(text)),
};

export function createFakePi(initialTools: string[] = ["read", "bash", "edit", "write", "grep"]) {
  const handlers: Record<string, Function[]> = {};
  const tools = new Map<string, any>();
  const commands = new Map<string, any>();
  const shortcuts = new Map<string, any>();
  const flags: Record<string, any> = {};
  const entries: any[] = [];
  const messages: any[] = [];
  let activeTools = [...initialTools];

  const pi: any = {
    on: (name: string, fn: Function) => {
      (handlers[name] ??= []).push(fn);
      return () => {};
    },
    registerTool: (def: any) => {
      tools.set(def.name, def);
    },
    registerCommand: (name: string, def: any) => {
      commands.set(name, def);
    },
    registerShortcut: (shortcut: string, def: any) => {
      shortcuts.set(shortcut, def);
    },
    registerFlag: (name: string, def: any) => {
      flags[name] = def;
    },
    getFlag: (name: string) => flags[name]?.default ?? false,
    getActiveTools: () => [...activeTools],
    setActiveTools: (names: string[]) => {
      activeTools = [...names];
    },
    getAllTools: () => [...tools.values()].map((tool) => ({ name: tool.name })),
    appendEntry: (customType: string, data: any) => {
      entries.push({ type: "custom", customType, data });
    },
    sendMessage: (msg: any, options: any) => {
      messages.push({ msg, options });
    },
  };

  return {
    pi,
    handlers,
    tools,
    commands,
    shortcuts,
    flags,
    entries,
    messages,
    getActiveTools: () => [...activeTools],
    setFlag: (name: string, value: unknown) => {
      flags[name] = { ...(flags[name] ?? {}), default: value };
    },
  };
}

export function createCustomUiHarness(options: { hasUI?: boolean; cwd?: string } = {}) {
  const customCalls: any[] = [];
  const editorTitles: string[] = [];
  const statuses: Array<[string, string | undefined]> = [];
  const widgets: Array<[string, any, any?]> = [];
  const notices: Array<[string, string | undefined]> = [];
  let editorResult: any = undefined;
  let editorHandler: ((title: string) => any) | undefined;
  const waiters: Array<() => void> = [];

  const ui: any = {
    custom(factory: any, options?: any) {
      return new Promise((resolve) => {
        const tui = { requestRender: () => {}, terminal: { rows: 24, columns: 80 } };
        const call: any = { tui, options, doneCalled: false, renders: 0 };
        tui.requestRender = () => {
          call.renders += 1;
        };
        const done = (result: any) => {
          call.doneCalled = true;
          resolve(result);
        };
        call.component = factory(tui, fakeTheme, {}, done);
        customCalls.push(call);
        for (const wake of waiters.splice(0)) wake();
      });
    },
    async editor(title: string) {
      editorTitles.push(title);
      if (editorHandler) return editorHandler(title);
      return editorResult;
    },
    confirm: async () => true,
    select: async () => undefined,
    notify: (message: string, level?: string) => {
      notices.push([message, level]);
    },
    setStatus: (key: string, text: string | undefined) => {
      statuses.push([key, text]);
    },
    setWidget: (key: string, content: any, options?: any) => {
      widgets.push([key, content, options]);
    },
  };

  const ctx: any = {
    cwd: options.cwd ?? process.cwd(),
    hasUI: options.hasUI ?? true,
    ui,
    sessionManager: { getBranch: () => [] },
  };

  return {
    ctx,
    ui,
    customCalls,
    editorTitles,
    statuses,
    widgets,
    notices,
    setEditorResult: (value: any) => {
      editorResult = value;
      editorHandler = undefined;
    },
    setEditorHandler: (fn: (title: string) => any) => {
      editorHandler = fn;
    },
    waitForCustom: async (index = 0) => {
      while (customCalls.length <= index) {
        await new Promise<void>((resolve) => waiters.push(resolve));
      }
      return customCalls[index];
    },
    latestCustom: () => customCalls[customCalls.length - 1],
  };
}

export function installExtension(
  installer: (pi: ExtensionAPI) => void,
): ReturnType<typeof createFakePi> {
  const f = createFakePi();
  installer(f.pi);
  return f;
}
