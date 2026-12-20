import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { installActionGuard } from "./action-guard.ts";
import { installAgents } from "./agents.ts";
import { installBackgroundBash } from "./background-bash.ts";
import { installCompaction } from "./compaction.ts";
import { installDeferredTools } from "./deferred.ts";
import { installFileState } from "./file-state.ts";
import { installPlanMode } from "./plan-mode.ts";
import { buildClaudePrompt, toolsFromSystemPromptOptions } from "./prompt.ts";
import { installReminders } from "./reminders.ts";
import { installSkills } from "./skills.ts";
import { installTasks } from "./tasks.ts";

export default function claudeHarness(pi: ExtensionAPI) {
  installReminders(pi);
  installFileState(pi);
  installActionGuard(pi);
  installTasks(pi);
  installPlanMode(pi);
  installSkills(pi);
  installAgents(pi);
  installBackgroundBash(pi);
  installDeferredTools(pi);
  installCompaction(pi);

  pi.on("before_agent_start", async (event) => {
    const options = event.systemPromptOptions;
    options.customPrompt = buildClaudePrompt({
      tools: toolsFromSystemPromptOptions(options),
      guidelines: [...(options.promptGuidelines ?? [])],
    });
  });
}
