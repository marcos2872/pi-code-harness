import { Box, MouseRegion, Text, type Component } from "@earendil-works/pi-tui";

export const PREVIEW_HEAD_TAIL_LINES = 5;

export function truncateOutputPreview(output: string, maxLines = PREVIEW_HEAD_TAIL_LINES): string {
  const lines = output.split(/\r?\n/);
  if (lines.length <= maxLines * 2) return output;
  const omitted = lines.length - maxLines * 2;
  return [
    ...lines.slice(0, maxLines),
    `… ${omitted} lines omitted …`,
    ...lines.slice(-maxLines),
  ].join("\n");
}

export interface CollapsibleMessageOptions {
  theme: { fg(color: string, text: string): string };
  bg: (line: string) => string;
  header: string;
  body: string;
  collapsedExtra?: string[];
  expandedFooter?: string[];
  outputPad?: number;
  expanded?: boolean;
  keyHint?: (binding: string, description: string) => string;
  previewLines?: number;
}

export function createCollapsibleMessage(options: CollapsibleMessageOptions): Component {
  const { theme } = options;
  const hint = (description: string) =>
    theme.fg(
      "muted",
      typeof options.keyHint === "function"
        ? options.keyHint("app.tools.expand", description)
        : `click ${description}`,
    );

  const box = new Box(options.outputPad ?? 1, 1, options.bg);
  let expanded = options.expanded ?? false;
  const redraw = () => {
    box.clear();
    const lines = [options.header, ...(options.collapsedExtra ?? [])];
    if (expanded) {
      lines.push("", truncateOutputPreview(options.body, options.previewLines));
      if (options.expandedFooter?.length) lines.push("", ...options.expandedFooter);
      lines.push("", hint("to collapse"));
    } else {
      lines.push(hint("to expand"));
    }
    box.addChild(new Text(lines.join("\n"), 0, 0));
  };
  redraw();

  return new MouseRegion(box, (event) => {
    if (event.type !== "click" || event.button !== "left") return undefined;
    expanded = !expanded;
    redraw();
    return { handled: true };
  });
}
