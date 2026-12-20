import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { convertToLlm, serializeConversation } from "@earendil-works/pi-coding-agent";
import { compactWithPiCodePrompt } from "./compaction-core.ts";

export function installCompaction(pi: ExtensionAPI): void {
  pi.on("session_before_compact", async (event, ctx) => {
    return compactWithPiCodePrompt(event, ctx, { serializeConversation, convertToLlm });
  });
}
