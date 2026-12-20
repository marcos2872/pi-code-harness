import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { classifyAction } from "./action-guard-core.ts";

const SHELL_TOOLS = new Set(["bash", "powershell", "bash_background"]);

const RISK_DESCRIPTIONS: Record<string, string> = {
  "git push": "enviar commits para um repositório remoto (git push)",
  "git reset --hard": "descartar alterações locais com git reset --hard",
  "git clean": "apagar arquivos não versionados com git clean",
  "recursive/forced rm": "apagar arquivos recursivamente ou à força (rm)",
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

export function installActionGuard(pi: ExtensionAPI): void {
  pi.on("tool_call", async (event, ctx) => {
    if (!SHELL_TOOLS.has(event.toolName)) return undefined;
    const input = event.input as { command?: unknown };
    if (typeof input.command !== "string") return undefined;
    const classification = classifyAction(input.command);
    if (classification.action === "allow") return undefined;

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
    const message = [
      "O agente quer executar uma ação que pode ser difícil de desfazer:",
      `  ${friendly}`,
      "",
      `Trecho detectado: ${snippet}`,
      "",
      "Comando completo:",
      clip(input.command, 1200),
      "",
      "Escolha Sim para permitir esta execução ou Não para cancelar.",
    ].join("\n");
    const approved = await ctx.ui.confirm("Confirmar ação potencialmente destrutiva?", message);
    if (!approved) return { block: true, reason: `Blocked by user (${reason}).` };
    return undefined;
  });
}
