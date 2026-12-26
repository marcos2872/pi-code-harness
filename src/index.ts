import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { installActionGuard } from "./action-guard.ts";
import { installBackgroundBash } from "./background-bash.ts";
import { getBackgroundShellStore } from "./background-shells.ts";
import { installBackgroundShellsUi } from "./background-shells-ui.ts";
import { installCompaction } from "./compaction.ts";
import { installDeferredTools } from "./deferred.ts";
import { installFileState } from "./file-state.ts";
import { installPlanMode } from "./plan-mode.ts";
import { buildPiCodePrompt, toolsFromSystemPromptOptions } from "./prompt.ts";
import { installReminders } from "./reminders.ts";
import { installSkills } from "./skills.ts";
import { installTasks } from "./tasks.ts";

export default function piCodeHarness(pi: ExtensionAPI) {
  installReminders(pi);
  installFileState(pi);
  installActionGuard(pi);
  installTasks(pi);
  installPlanMode(pi);
  installSkills(pi);
  const backgroundShells = installBackgroundBash(pi, getBackgroundShellStore());
  installBackgroundShellsUi(pi, backgroundShells);
  installDeferredTools(pi);
  installCompaction(pi);

  pi.on("before_agent_start", async (event) => {
    const options = event.systemPromptOptions;
    options.customPrompt = buildPiCodePrompt({
      tools: toolsFromSystemPromptOptions(options),
      guidelines: [...(options.promptGuidelines ?? [])],
    });
  });
}
