import { randomUUID } from "node:crypto";

export interface CompactionPromptInput {
  conversationText: string;
  previousSummary?: string;
  turnPrefixText?: string;
  customInstructions?: string;
}

export function buildCompactionPrompt(input: CompactionPromptInput): string {
  const previous = input.previousSummary ? `\n\nPrevious summary for context:\n${input.previousSummary}` : "";
  const prefix = input.turnPrefixText
    ? `\n\nCurrent user-message prefix (early part of the split turn):\n${input.turnPrefixText}`
    : "";
  const instructions = input.customInstructions?.trim()
    ? `\n\nAdditional instructions for this summary:\n${input.customInstructions.trim()}`
    : "";

  return `Your task is to create a detailed summary of the conversation so far. This summary will be placed at the start of a continuing session; newer messages that build on this context will follow after your summary (you do not see them here). Summarize thoroughly so that someone reading only your summary and then the newer messages can fully understand what happened and continue the work.

Note any security-relevant instructions or constraints the user stated (e.g., sensitive files or data to avoid, operations that must not be performed, credential or secret handling rules). These MUST be preserved verbatim in the summary so they continue to apply after compaction.

Your summary must include the following nine sections, in this order:

1. Primary Request and Intent: Capture all of the user's explicit requests and intents in detail.
2. Key Technical Concepts: List all important technical concepts, technologies, and frameworks discussed.
3. Files and Code Sections: Enumerate specific files and code sections examined, modified, or created. Pay special attention to the most recent messages and include full code snippets where applicable and explain why each file is important.
4. Errors and fixes: List errors encountered and how they were fixed. Pay special attention to user feedback and any instructions the user gave to do something differently.
5. Problem Solving: Document problems solved and any ongoing troubleshooting efforts.
6. All user messages: List ALL user messages that are not tool results, preserving any security-relevant instructions or constraints verbatim.
7. Pending Tasks: List tasks explicitly requested but not yet completed, and anything still in progress.
8. Current Work: Describe precisely what was being worked on immediately before this summary, including recent edits, commands, and results.
9. Optional Next Step: The next step directly in line with the user's most recent request, or "(none)" if the work is complete. Quote the relevant user/task text when possible.

Only include facts supported by the conversation; clearly mark anything uncertain or not verified. State each fact once, in the section where it belongs.

Conversation to summarize:
<conversation>
${input.conversationText}
</conversation>${previous}${prefix}${instructions}`;
}

export interface CompactionHookDeps {
  serializeConversation: (messages: any[]) => string;
  convertToLlm: (messages: any[]) => any[];
}

export function extractSummaryText(response: any): string {
  const content = response?.content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((c: any) => c && c.type === "text" && typeof c.text === "string")
    .map((c: any) => c.text)
    .join("\n")
    .trim();
}

export async function compactWithClaudePrompt(
  event: any,
  ctx: any,
  deps: CompactionHookDeps,
): Promise<any | undefined> {
  try {
    const preparation = event.preparation;
    if (!preparation) return undefined;
    const model = ctx.model;
    if (!model || !ctx.modelRegistry?.complete) return undefined;

    const conversationMessages = preparation.messagesToSummarize ?? [];
    const prefixMessages = preparation.turnPrefixMessages ?? [];
    if (conversationMessages.length === 0 && prefixMessages.length === 0 && !preparation.previousSummary) {
      return undefined;
    }

    const conversationText = deps.serializeConversation(deps.convertToLlm(conversationMessages));
    const turnPrefixText =
      prefixMessages.length > 0 ? deps.serializeConversation(deps.convertToLlm(prefixMessages)) : undefined;
    const prompt = buildCompactionPrompt({
      conversationText,
      previousSummary: preparation.previousSummary,
      turnPrefixText,
      customInstructions: event.customInstructions,
    });

    const response = await ctx.modelRegistry.complete(
      model,
      {
        messages: [
          {
            role: "user",
            content: [{ type: "text", text: prompt }],
            timestamp: Date.now(),
          },
        ],
      },
      {
        maxTokens: 8192,
        signal: event.signal,
        cacheRetention: "none",
        sessionId: randomUUID(),
      },
    );

    const summary = extractSummaryText(response);
    if (!summary) return undefined;

    return {
      compaction: {
        summary,
        firstKeptEntryId: preparation.firstKeptEntryId,
        tokensBefore: preparation.tokensBefore,
        usage: response.usage,
      },
    };
  } catch {
    // Returning undefined falls back to Pi's default compaction.
    return undefined;
  }
}
