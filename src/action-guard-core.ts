export interface ActionClassification {
  action: "allow" | "confirm";
  reason?: string;
  snippet?: string;
}

const GIT_GLOBAL_OPTS = String.raw`(?:\s+(?:-[A-Za-z](?:\s+\S+)?|--[A-Za-z0-9-]+(?:=\S+)?))*`;
const gitRule = (subcommand: string) =>
  new RegExp(String.raw`\bgit${GIT_GLOBAL_OPTS}\s+${subcommand}\b`, "i");

const RISKY_RULES: { label: string; pattern: RegExp }[] = [
  { label: "git push", pattern: gitRule("push") },
  { label: "git reset --hard", pattern: gitRule("reset\\s+--hard") },
  { label: "git clean", pattern: gitRule("clean") },
  { label: "recursive/forced rm", pattern: /\brm\b[^\n;&|]*(?:\s(?:-[A-Za-z]*[rf][A-Za-z]*\b|--(?:recursive|force)\b))/i },
  { label: "recursive chmod/chown", pattern: /\b(?:chmod|chown|chgrp)\b[^\n;&|]*(?:\s(?:-[A-Za-z]*R[A-Za-z]*|--recursive)\b)/i },
  { label: "process kill", pattern: /\b(?:killall|pkill)\b|\bkill\s+-9\b/i },
  { label: "service control", pattern: /\bsystemctl\s+(?:start|stop|restart|enable|disable)\b/i },
  { label: "package publish", pattern: /\b(?:npm|pnpm|yarn)\s+publish\b/i },
  { label: "GitHub merge/release", pattern: /\bgh\s+(?:pr\s+merge|release\s+(?:create|delete))\b/i },
  { label: "remote script pipe", pattern: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:ba|z|da)?sh\b/i },
  { label: "destructive SQL", pattern: /\bDROP\s+(?:TABLE|DATABASE|SCHEMA)\b|\bTRUNCATE\s+TABLE\b/i },
];

export function classifyAction(command: string): ActionClassification {
  for (const rule of RISKY_RULES) {
    const match = rule.pattern.exec(command);
    if (match) {
      return { action: "confirm", reason: rule.label, snippet: commandSegment(command, match.index, match.index + match[0].length) };
    }
  }
  return { action: "allow" };
}

const MAX_SNIPPET = 220;

function clip(text: string, max = MAX_SNIPPET): string {
  const clean = text.trim().replace(/\s+/g, " ");
  return clean.length > max ? `${clean.slice(0, max - 3)}...` : clean;
}

function commandSegment(command: string, start: number, end: number): string {
  let left = 0;
  let right = command.length;
  for (let i = start - 1; i >= 0; i--) {
    if (command[i] === ";" || command[i] === "\n") {
      left = i + 1;
      break;
    }
  }
  for (let i = end; i < command.length; i++) {
    if (command[i] === ";" || command[i] === "\n") {
      right = i;
      break;
    }
  }
  return clip(command.slice(left, right)) || clip(command.slice(start, end));
}
