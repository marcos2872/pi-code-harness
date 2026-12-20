export interface ActionClassification {
  action: "allow" | "confirm";
  reason?: string;
}

const RISKY_RULES: { label: string; pattern: RegExp }[] = [
  { label: "git push", pattern: /\bgit\s+push\b/i },
  { label: "git reset --hard", pattern: /\bgit\s+reset\s+--hard\b/i },
  { label: "git clean", pattern: /\bgit\s+clean\b/i },
  { label: "recursive/forced rm", pattern: /\brm\s+(?:-[A-Za-z]*[rf][A-Za-z]*\b|[^\n]*\s-[A-Za-z]*[rf])/i },
  { label: "recursive chmod/chown", pattern: /\b(?:chmod|chown|chgrp)\s+[^\n]*\s-R\b|\b(?:chmod|chown|chgrp)\s+-R\b/i },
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
