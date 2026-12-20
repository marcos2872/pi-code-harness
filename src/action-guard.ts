import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { classifyAction } from "./action-guard-core.ts";

const SHELL_TOOLS = new Set(["bash", "powershell", "bash_background"]);
const SESSION_ENTRY = "pi-code.action-guard";
const PROJECT_CONFIG = join(".pi", "action-guard.json");
const CHOICE_ALLOW = "Sim, executar agora";
const CHOICE_DENY = "Não";
const CHOICE_ALLOW_SESSION = "Sim, e não perguntar mais nesta sessão";
const CHOICE_ALLOW_PROJECT = "Sim, e não perguntar mais neste projeto";
const CHOICES = [CHOICE_ALLOW, CHOICE_DENY, CHOICE_ALLOW_SESSION, CHOICE_ALLOW_PROJECT];

const RISK_DESCRIPTIONS: Record<string, string> = {
  "git force push": "forçar push para o repositório remoto (git push --force)",
  "git force pull": "forçar atualização do repositório local (git pull --force)",
  "git reset --hard": "descartar alterações locais com git reset --hard",
  "git clean": "apagar arquivos não versionados com git clean -f",
  "recursive/forced rm": "apagar arquivos recursivamente ou à força fora de pastas temporárias (rm)",
  "recursive chmod/chown": "alterar permissões ou dono recursivamente (chmod/chown)",
  "process kill": "encerrar processos à força (killall/pkill/kill -9)",
  "service control": "iniciar, parar ou ativar serviços do sistema (systemctl)",
  "package publish": "publicar um pacote (npm/pnpm/yarn publish)",
  "GitHub merge/release": "fazer merge de PR ou publicar/apagar release no GitHub (gh)",
  "remote script pipe": "baixar um script remoto e executar direto no shell (curl | sh)",
  "destructive SQL": "apagar tabelas ou banco com SQL destrutivo (DROP/TRUNCATE)",
};

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}

function projectConfigPath(cwd: string): string {
  return join(cwd, PROJECT_CONFIG);
}

function projectSkipEnabled(cwd: string): boolean {
  try {
    const raw = JSON.parse(readFileSync(projectConfigPath(cwd), "utf8")) as { skipConfirmation?: unknown };
    return raw?.skipConfirmation === true;
  } catch {
    return false;
  }
}

function enableProjectSkip(cwd: string): string {
  const path = projectConfigPath(cwd);
  let current: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) current = parsed as Record<string, unknown>;
  } catch {}
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ ...current, skipConfirmation: true }, null, 2) + "\n", "utf8");
  return path;
}

export function installActionGuard(pi: ExtensionAPI): void {
  let skipSession = false;

  const restore = (ctx: ExtensionContext) => {
    skipSession = false;
    for (const entry of ctx.sessionManager?.getBranch?.() ?? []) {
      if (entry.type === "custom" && (entry as any).customType === SESSION_ENTRY) {
        skipSession = (entry as any).data?.skipConfirmation === true;
      }
    }
  };

  pi.on("session_start", (_event, ctx) => restore(ctx));
  pi.on("session_tree", (_event, ctx) => restore(ctx));

  pi.on("tool_call", async (event, ctx) => {
    if (!SHELL_TOOLS.has(event.toolName)) return undefined;
    const input = event.input as { command?: unknown };
    if (typeof input.command !== "string") return undefined;
    const classification = classifyAction(input.command);
    if (classification.action === "allow") return undefined;

    const cwd = ctx.cwd ?? process.cwd();
    if (skipSession || projectSkipEnabled(cwd)) return undefined;

    const reason = classification.reason ?? "risky action";
    if (!ctx.hasUI) {
      const detail = classification.snippet ? ` (${classification.snippet})` : "";
      return {
        block: true,
        reason: `Blocked: risky action "${reason}"${detail} requires user confirmation, but no UI is available.`,
      };
    }

    const friendly = RISK_DESCRIPTIONS[reason] ?? reason;
    const snippet = classification.snippet || reason;
    const title = [
      "Confirmar ação potencialmente destrutiva?",
      "",
      `O agente quer: ${friendly}`,
      `Trecho detectado: ${snippet}`,
      "",
      "Comando completo:",
      clip(input.command, 1200),
    ].join("\n");
    const choice = await ctx.ui.select(title, CHOICES);

    if (choice === CHOICE_ALLOW_SESSION) {
      skipSession = true;
      pi.appendEntry?.(SESSION_ENTRY, { skipConfirmation: true });
      ctx.ui.notify?.("Confirmações do action-guard desativadas nesta sessão.", "info");
      return undefined;
    }
    if (choice === CHOICE_ALLOW_PROJECT) {
      const path = enableProjectSkip(cwd);
      ctx.ui.notify?.(`Confirmações do action-guard desativadas neste projeto (${path}).`, "info");
      return undefined;
    }
    if (choice === CHOICE_ALLOW) return undefined;
    return { block: true, reason: `Blocked by user (${reason}).` };
  });
}
