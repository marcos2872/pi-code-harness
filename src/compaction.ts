import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { convertToLlm, serializeConversation } from "@earendil-works/pi-coding-agent";
import { compactWithClaudePrompt } from "./compaction-core.ts";

export function installCompaction(pi: ExtensionAPI): void {
  pi.on("session_before_compact", async (event, ctx) => {
    return compactWithClaudePrompt(event, ctx, { serializeConversation, convertToLlm });
  });
}
