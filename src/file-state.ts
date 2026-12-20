import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { FileStateTracker } from "./file-state-core.ts";

const STATE_ENTRY = "claude-harness.file-state";

function inputPath(input: unknown): string | null {
  if (!input || typeof input !== "object") return null;
  const path = (input as { path?: unknown }).path;
  return typeof path === "string" && path.length > 0 ? path : null;
}

export function installFileState(pi: ExtensionAPI): void {
  const tracker = new FileStateTracker();

  const persist = () => {
    pi.appendEntry(STATE_ENTRY, { files: tracker.snapshot() });
  };

  const restore = (ctx: ExtensionContext) => {
    const branch = ctx.sessionManager.getBranch();
    let latest: Record<string, any> | undefined;
    for (const entry of branch) {
      if (entry.type === "custom" && (entry as any).customType === STATE_ENTRY) {
        const data = (entry as any).data;
        if (data && data.files) latest = data.files;
      }
    }
    tracker.restore(latest);
  };

  pi.on("session_start", (_event, ctx) => restore(ctx));
  pi.on("session_tree", (_event, ctx) => restore(ctx));

  pi.on("tool_call", (event, ctx) => {
    if (event.toolName === "edit") {
      const path = inputPath(event.input);
      if (!path) return undefined;
      const check = tracker.checkEdit(path, ctx.cwd);
      if (!check.ok) return { block: true, reason: check.reason };
    }
    if (event.toolName === "write") {
      const path = inputPath(event.input);
      if (!path) return undefined;
      const check = tracker.checkWrite(path, ctx.cwd);
      if (!check.ok) return { block: true, reason: check.reason };
    }
    return undefined;
  });

  pi.on("tool_result", (event, ctx) => {
    if (event.isError) return undefined;
    const path = inputPath(event.input);
    if (!path) return undefined;
    if (event.toolName === "read") {
      tracker.recordRead(path, ctx.cwd);
      persist();
    } else if (event.toolName === "edit" || event.toolName === "write") {
      tracker.recordWrite(path, ctx.cwd);
      persist();
    }
    return undefined;
  });
}
