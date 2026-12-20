import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const HARNESS_TOOLS = ["grep", "find", "ls", "tool_search", "codemode"];

export function ensureToolSearchActive(pi: ExtensionAPI): void {
  const all = typeof pi.getAllTools === "function" ? pi.getAllTools() : [];
  const names = new Set(all.map((tool) => tool.name));
  const active = typeof pi.getActiveTools === "function" ? pi.getActiveTools() : [];
  const add = HARNESS_TOOLS.filter((name) => names.has(name) && !active.includes(name));
  if (add.length > 0) pi.setActiveTools([...active, ...add]);
}

export function installDeferredTools(pi: ExtensionAPI): void {
  pi.on("session_start", () => ensureToolSearchActive(pi));
  pi.on("before_agent_start", () => ensureToolSearchActive(pi));
}
