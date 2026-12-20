import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const PI_CODE_PROMPT_PATH = fileURLToPath(
  new URL("../resources/prompts/pi-code-system.md", import.meta.url),
);

const TEMPLATE = readFileSync(PI_CODE_PROMPT_PATH, "utf8");

export interface ToolListing {
  name: string;
  snippet: string;
}

export interface PiCodePromptOptions {
  tools?: ToolListing[];
  guidelines?: string[];
}

function renderTools(tools: ToolListing[], guidelines: string[]): string {
  const lines: string[] = [];
  if (tools.length > 0) {
    for (const tool of tools) {
      const snippet = tool.snippet.trim();
      lines.push(snippet ? `- ${tool.name}: ${snippet}` : `- ${tool.name}`);
    }
  } else {
    lines.push("(none)");
  }
  const unique = [...new Set(guidelines.map((g) => g.trim()).filter(Boolean))];
  if (unique.length > 0) {
    lines.push("", "Guidelines:");
    for (const guideline of unique) lines.push(`- ${guideline}`);
  }
  return lines.join("\n");
}

export function buildPiCodePrompt(options: PiCodePromptOptions = {}): string {
  return TEMPLATE.replace("{{TOOLS}}", () => renderTools(options.tools ?? [], options.guidelines ?? []));
}

/** Build the tool listing from Pi's systemPromptOptions (selected/visible tools only). */
export function toolsFromSystemPromptOptions(options: {
  selectedTools?: string[];
  hiddenTools?: string[];
  toolSnippets?: Record<string, string>;
}): ToolListing[] {
  const hidden = new Set(options.hiddenTools ?? []);
  const snippets = options.toolSnippets ?? {};
  return (options.selectedTools ?? [])
    .filter((name) => !hidden.has(name))
    .map((name) => ({ name, snippet: snippets[name] ?? "" }));
}
