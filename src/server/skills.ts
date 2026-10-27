import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SKILL_IDS, type SkillId } from "../domain/types.ts";

export function parseSkillMeta(text: string): { name: string; description: string } {
  const front = text.split(/^---$/m)[1] ?? "";
  const name = /^name:\s*(.+)$/m.exec(front)?.[1]?.trim() ?? "";
  const lines = front.split("\n");
  const start = lines.findIndex((l) => l.startsWith("description:"));
  const inline = lines[start]?.replace(/^description:\s*>?-?\s*/, "") ?? "";
  const folded = lines.slice(start + 1).filter((l) => /^\s+\S/.test(l)).map((l) => l.trim());
  return { name, description: [inline, ...folded].filter(Boolean).join(" ") };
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
