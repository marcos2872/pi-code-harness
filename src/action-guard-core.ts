export interface ActionClassification {
  action: "allow" | "confirm";
  reason?: string;
  snippet?: string;
}

interface RiskHit {
  label: string;
  index: number;
  length: number;
}

const GIT_GLOBAL_OPTS = String.raw`(?:\s+(?:-[A-Za-z](?:\s+\S+)?|--[A-Za-z0-9-]+(?:=\S+)?))*`;

const RISKY_RULES: { label: string; pattern: RegExp }[] = [
  { label: "recursive chmod/chown", pattern: /\b(?:chmod|chown|chgrp)\b[^\n;&|]*(?:\s(?:-[A-Za-z]*R[A-Za-z]*|--recursive)\b)/i },
  { label: "process kill", pattern: /\b(?:killall|pkill)\b|\bkill\s+-9\b/i },
  { label: "service control", pattern: /\bsystemctl\s+(?:start|stop|restart|enable|disable)\b/i },
  { label: "package publish", pattern: /\b(?:npm|pnpm|yarn)\s+publish\b/i },
  { label: "GitHub merge/release", pattern: /\bgh\s+(?:pr\s+merge|release\s+(?:create|delete))\b/i },
  { label: "remote script pipe", pattern: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:ba|z|da)?sh\b/i },
  { label: "destructive SQL", pattern: /\bDROP\s+(?:TABLE|DATABASE|SCHEMA)\b|\bTRUNCATE\s+TABLE\b/i },
];

function hasShortFlag(args: string[], letters: string): boolean {
  return args.some(
    (arg) => /^-[A-Za-z]+$/.test(arg) && [...arg.slice(1)].some((ch) => letters.includes(ch)),
  );
}

function findGitRisk(command: string): RiskHit | undefined {
  const re = new RegExp(
    String.raw`\bgit${GIT_GLOBAL_OPTS}\s+(push|pull|clean|reset)\b([^\n;&|]*)`,
    "gi",
  );
  let hitPush: RiskHit | undefined;
  let hitReset: RiskHit | undefined;
  let hitClean: RiskHit | undefined;
  let hitPull: RiskHit | undefined;
  let match: RegExpExecArray | null;
  while ((match = re.exec(command))) {
    const sub = match[1].toLowerCase();
    const args = match[2].trim().split(/\s+/).filter(Boolean);
    const hit = (label: string): RiskHit => ({ label, index: match!.index, length: match![0].length });
    if (sub === "push") {
      const forced = args.some(
        (arg) =>
          arg === "--force" ||
          arg.startsWith("--force-with-lease") ||
          arg === "--force-if-includes" ||
          /^\+./.test(arg) ||
          hasShortFlag([arg], "f"),
      );
      if (forced && !hitPush) hitPush = hit("git force push");
    } else if (sub === "reset" && args.includes("--hard")) {
      if (!hitReset) hitReset = hit("git reset --hard");
    } else if (sub === "clean" && args.some((arg) => arg === "--force" || hasShortFlag([arg], "f"))) {
      if (!hitClean) hitClean = hit("git clean");
    } else if (sub === "pull" && args.some((arg) => arg === "--force" || hasShortFlag([arg], "f"))) {
      if (!hitPull) hitPull = hit("git force pull");
    }
  }
  return hitPush ?? hitReset ?? hitClean ?? hitPull;
}

interface ShellWord {
  text: string;
  start: number;
}

interface ShellCommand {
  words: ShellWord[];
  start: number;
}

function tokenizeShell(command: string): ShellCommand[] {
  const commands: ShellCommand[] = [];
  let words: ShellWord[] = [];
  let text = "";
  let wordStart = -1;
  let quote: "'" | '"' | null = null;
  const pushWord = () => {
    if (wordStart >= 0) {
      words.push({ text, start: wordStart });
      text = "";
      wordStart = -1;
    }
  };
  const pushCommand = () => {
    pushWord();
    if (words.length > 0) {
      commands.push({ words, start: words[0].start });
      words = [];
    }
  };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (quote === '"' && ch === "\\" && i + 1 < command.length) text += command[++i];
      else text += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      if (wordStart < 0) wordStart = i;
      quote = ch;
      continue;
    }
    if (ch === "\\" && i + 1 < command.length) {
      if (wordStart < 0) wordStart = i;
      text += command[++i];
      continue;
    }
    if (ch === ";" || ch === "\n" || ch === "|" || ch === "&" || ch === "(" || ch === ")") {
      pushCommand();
      continue;
    }
    if (/\s/.test(ch)) {
      pushWord();
      continue;
    }
    if (wordStart < 0) wordStart = i;
    text += ch;
  }
  pushCommand();
  return commands;
}

const TEMP_ROOTS = ["/tmp", "/var/tmp", "/private/tmp"];

function normalizePosixPath(path: string): string {
  const absolute = path.startsWith("/");
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length > 0 && parts[parts.length - 1] !== "..") parts.pop();
      else if (!absolute) parts.push("..");
    } else {
      parts.push(part);
    }
  }
  return (absolute ? "/" : "") + parts.join("/");
}

function isLiteralTempPath(value: string): boolean {
  if (!value.startsWith("/")) return false;
  const normalized = normalizePosixPath(value);
  return TEMP_ROOTS.some((root) => normalized === root || normalized.startsWith(`${root}/`));
}

function isTempValue(value: string): boolean {
  if (/\bmktemp\b/.test(value)) return true;
  const tmpdir = /^\$(?:\{TMPDIR\}|TMPDIR)(?=$|\/)(.*)$/.exec(value);
  if (tmpdir) {
    const suffix = tmpdir[1].replace(/^\/+/, "");
    return isLiteralTempPath(suffix ? `/tmp/${suffix}` : "/tmp");
  }
  return isLiteralTempPath(value);
}

function collectTempVars(command: string): Map<string, boolean> {
  const vars = new Map<string, boolean>();
  const assignRe = /\b([A-Za-z_][A-Za-z0-9_]*)=(?:"([^"]*)"|'([^']*)'|([^\s;&|]+))/g;
  for (const match of command.matchAll(assignRe)) {
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    vars.set(match[1], isTempValue(value));
  }
  return vars;
}

function isTempTarget(raw: string, vars: Map<string, boolean>): boolean {
  if (/^\$\(\s*mktemp\b[^)]*\)$/.test(raw)) return true;
  const varMatch = /^\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))(?=$|\/)/.exec(raw);
  if (varMatch) {
    const name = varMatch[1] ?? varMatch[2];
    const isTemp = vars.has(name) ? vars.get(name) === true : name === "TMPDIR";
    if (!isTemp) return false;
    const suffix = raw.slice(varMatch[0].length).replace(/^\/+/, "");
    return isLiteralTempPath(suffix ? `/tmp/${suffix}` : "/tmp");
  }
  return isLiteralTempPath(raw);
}

function isRiskyRmArgs(args: string[], vars: Map<string, boolean>): boolean {
  let risky = false;
  let afterDoubleDash = false;
  const targets: string[] = [];
  for (const arg of args) {
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith("-") && arg !== "-") {
      if (arg === "--recursive" || arg === "--force" || (/^-[A-Za-z]+$/.test(arg) && /[rRf]/.test(arg))) {
        risky = true;
      }
      continue;
    }
    targets.push(arg);
  }
  if (!risky) return false;
  if (targets.length === 0) return true;
  return targets.some((target) => !isTempTarget(target, vars));
}

function findRmRisk(command: string): RiskHit | undefined {
  const vars = collectTempVars(command);
  const inspect = (code: string): number | undefined => {
    for (const cmd of tokenizeShell(code)) {
      for (let i = 0; i < cmd.words.length; i++) {
        const word = cmd.words[i].text;
        if (word === "rm" || word.endsWith("/rm")) {
          const args = cmd.words.slice(i + 1).map((w) => w.text);
          if (isRiskyRmArgs(args, vars)) return cmd.start;
        }
      }
      const first = cmd.words[0]?.text ?? "";
      const rest = cmd.words.slice(1).map((w) => w.text);
      if (first === "trap" && rest[0] && /\brm\b/.test(rest[0]) && inspect(rest[0]) !== undefined) {
        return cmd.start;
      }
      if (["bash", "sh", "zsh", "dash"].includes(first) && rest[0] === "-c" && rest[1] && inspect(rest[1]) !== undefined) {
        return cmd.start;
      }
      if (first === "eval" && rest.length > 0 && inspect(rest.join(" ")) !== undefined) return cmd.start;
    }
    return undefined;
  };
  const index = inspect(command);
  if (index === undefined) return undefined;
  return { label: "recursive/forced rm", index, length: 0 };
}

export function classifyAction(command: string): ActionClassification {
  const custom = findGitRisk(command) ?? findRmRisk(command);
  if (custom) {
    return {
      action: "confirm",
      reason: custom.label,
      snippet: commandSegment(command, custom.index, custom.index + custom.length),
    };
  }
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
