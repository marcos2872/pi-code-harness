import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export interface SkillEntry {
  name: string;
  description?: string;
  filePath?: string;
  baseDir?: string;
  disableModelInvocation?: boolean;
}

export function resolveSkillContent(skills: SkillEntry[], name: string, args?: string): string {
  const skill = skills.find((s) => s.name === name);
  if (!skill) {
    const available = skills
      .filter((s) => !s.disableModelInvocation)
      .map((s) => s.name)
      .join(", ");
    throw new Error(`Unknown skill "${name}". Available skills: ${available || "(none)"}`);
  }
  if (!skill.filePath) throw new Error(`Skill "${name}" has no SKILL.md path`);
  const content = readFileSync(skill.filePath, "utf8");
  const baseDir = skill.baseDir ?? dirname(skill.filePath);
  const suffix = args?.trim() ? `\n\nArguments for this skill invocation:\n${args.trim()}` : "";
  return `Base directory for this skill: ${baseDir}\n\n${content}${suffix}`;
}

const SkillParams = Type.Object({
  skill: Type.String({ description: "Exact skill name from the available skills listing" }),
  args: Type.Optional(Type.String({ description: "Optional arguments/instructions for the skill" })),
});

export function installSkills(pi: ExtensionAPI): void {
  let skills: SkillEntry[] = [];

  pi.on("before_agent_start", (event) => {
    const list = (event.systemPromptOptions.skills ?? []) as SkillEntry[];
    skills = list.map((s) => ({ ...s }));
  });

  pi.registerTool({
    name: "skill",
    label: "Skill",
    description:
      "Load a packaged workflow by name and return its full instructions. Available skills are listed in the session prompt with descriptions and locations. Call this when the task matches a listed skill or when the user explicitly asks for it.",
    parameters: SkillParams,
    async execute(_id, params) {
      const content = resolveSkillContent(skills, params.skill, params.args);
      return {
        content: [{ type: "text" as const, text: content }],
        details: { skill: params.skill },
      };
    },
  });
}
