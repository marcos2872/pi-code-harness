export interface ActionClassification {
  action: "allow" | "confirm";
  reason?: string;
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
    if (rule.pattern.test(command)) {
      return { action: "confirm", reason: rule.label };
    }
  }
  return { action: "allow" };
}
