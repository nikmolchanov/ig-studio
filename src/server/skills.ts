import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SKILL_IDS, type SkillId } from "../domain/types.ts";

/** Reads `name` and `description` (one line or a folded `>-` block) from SKILL.md frontmatter. */
export function parseSkillMeta(text: string): { name: string; description: string } {
  const front = text.split(/^---$/m)[1] ?? "";
  const name = /^name:\s*(.+)$/m.exec(front)?.[1]?.trim() ?? "";
  const block = /^description:[ \t]*(?:>-?)?[ \t]*(.*)\n((?:[ \t]+\S.*\n?)*)/m.exec(front);
  const words = block ? [block[1]!, ...block[2]!.split("\n").map((l) => l.trim())] : [];
  return { name, description: words.filter(Boolean).join(" ") };
}

export interface SkillInfo {
  id: SkillId;
  description: string;
}

export function loadSkills(pluginDir: string): SkillInfo[] {
  return SKILL_IDS.map((id) => ({
    id,
    description: parseSkillMeta(readFileSync(join(pluginDir, "skills", id, "SKILL.md"), "utf8")).description,
  }));
}
