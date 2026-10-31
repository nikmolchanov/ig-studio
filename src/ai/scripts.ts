// The instagram-agent plugin's own Python scripts, run by the app itself: the same checks Claude runs
// inside a skill, but instant and without a Claude call. Their JSON is parsed here, where it comes in.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { Exec } from "../media/exec.ts";

export interface ScriptsOptions {
  pluginDir: string;
  python: string;
  /** Where the input texts are written for the scripts to read. */
  workDir: string;
  exec: Exec;
}

/** Exit 1 is a script's "not good enough" verdict with a valid answer; 2 and above are errors. */
const ANSWER_CODES = [0, 1];

const checksOf = <T extends z.ZodTypeAny>(item: T) => z.record(z.string(), item);
const scoreCheck = z.object({ score: z.number(), detail: z.string() });
const toChecks = (checks: Record<string, { score: number; detail: string }>) => Object.entries(checks).map(([name, c]) => ({ name, ...c }));

const humanizeSchema = z.object({
  text: z.string(),
  report: z.object({
    invisible: z.array(z.object({ name: z.string(), count: z.number() })),
    typographic: z.array(z.object({ name: z.string(), count: z.number(), to: z.string() })),
    lexical: z.array(z.object({ find: z.string(), replace: z.string(), count: z.number() })),
    structures: z.array(z.object({ name: z.string(), count: z.number(), fix: z.string() })),
  }),
});

const detectSchema = z.object({ checks: checksOf(scoreCheck), human_score: z.number(), verdict: z.string() });

const hookSchema = z.object({ hook: z.string(), checks: checksOf(scoreCheck), weakest: z.string(), flags: z.array(z.string()), score: z.number(), verdict: z.string() });
/** One hook comes back as an object, several as a list. */
const hooksSchema = z.union([z.array(hookSchema), hookSchema.transform((h) => [h])]);

const captionSchema = z.object({
  visible: z.string(),
  truncated: z.boolean(),
  characters: z.number(),
  checks: z.array(z.object({ check: z.string(), status: z.enum(["PASS", "WARN", "FAIL"]), detail: z.string() })),
  verdict: z.enum(["READY", "REVIEW", "FIX"]),
});

const beatsSchema = z.object({
  total_seconds: z.number(),
  beats: z.array(z.object({ start: z.number(), dur: z.number(), text: z.string(), label: z.string(), flags: z.array(z.string()) })),
  notes: z.array(z.string()),
});

export interface Change {
  kind: "invisible" | "typographic" | "lexical";
  what: string;
  /** What it became; null when it was deleted. */
  to: string | null;
  count: number;
}

export interface Humanized {
  text: string;
  changes: Change[];
  /** Patterns the script points out but does not rewrite. */
  flags: { what: string; count: number; fix: string }[];
}

export interface ScoreCheck {
  name: string;
  score: number;
  detail: string;
}

export interface HookScore {
  hook: string;
  score: number;
  verdict: string;
  weakest: string;
  flags: string[];
  checks: ScoreCheck[];
}

export interface CaptionReview {
  visible: string;
  truncated: boolean;
  characters: number;
  checks: { name: string; status: "PASS" | "WARN" | "FAIL"; detail: string }[];
  verdict: "READY" | "REVIEW" | "FIX";
}

export interface BeatSheet {
  totalSeconds: number;
  beats: { start: number; dur: number; text: string; label: string; flags: string[] }[];
  notes: string[];
}

export class PluginScripts {
  private readonly opts: ScriptsOptions;

  constructor(opts: ScriptsOptions) {
    this.opts = opts;
  }

  async humanize(text: string): Promise<Humanized> {
    const r = humanizeSchema.parse(await this.run("ig-human/humanize.py", text, []));
    return {
      // The script ends the text with a newline the user did not write.
      text: r.text.replace(/\n$/, ""),
      changes: [
        ...r.report.invisible.map((c) => ({ kind: "invisible" as const, what: c.name, to: null, count: c.count })),
        ...r.report.typographic.map((c) => ({ kind: "typographic" as const, what: c.name, to: c.to, count: c.count })),
        ...r.report.lexical.map((c) => ({ kind: "lexical" as const, what: c.find, to: c.replace === "(deleted)" ? null : c.replace, count: c.count })),
      ],
      flags: r.report.structures.map((s) => ({ what: s.name, count: s.count, fix: s.fix })),
    };
  }

  async detect(text: string): Promise<{ checks: ScoreCheck[]; humanScore: number; verdict: string }> {
    const r = detectSchema.parse(await this.run("ig-human/detect.py", text, []));
    return { checks: toChecks(r.checks), humanScore: r.human_score, verdict: r.verdict };
  }

  async hookscore(hooks: string[]): Promise<HookScore[]> {
    const lines = hooks.map((h) => h.trim()).filter(Boolean);
    if (!lines.length) return [];
    const r = hooksSchema.parse(await this.run("ig-reel/hookscore.py", lines.join("\n"), []));
    return r.map((h) => ({ hook: h.hook, score: h.score, verdict: h.verdict, weakest: h.weakest, flags: h.flags, checks: toChecks(h.checks) }));
  }

  async caption(caption: string, keywords: string[] = []): Promise<CaptionReview> {
    const r = captionSchema.parse(await this.run("ig-caption/caption.py", caption, keywords.length ? ["--keywords", keywords.join(",")] : []));
    return { visible: r.visible, truncated: r.truncated, characters: r.characters, checks: r.checks.map((c) => ({ name: c.check, status: c.status, detail: c.detail })), verdict: r.verdict };
  }

  async beats(script: string, target?: number): Promise<BeatSheet> {
    const r = beatsSchema.parse(await this.run("ig-reel/beats.py", script, target === undefined ? [] : ["--target", String(target)]));
    return { totalSeconds: r.total_seconds, beats: r.beats, notes: r.notes };
  }

  /** Writes the input to a file the script reads, and returns the script's JSON. */
  private async run(script: string, input: string, args: string[]): Promise<unknown> {
    mkdirSync(this.opts.workDir, { recursive: true });
    const dir = mkdtempSync(join(this.opts.workDir, "script-"));
    try {
      const file = join(dir, "input.txt");
      writeFileSync(file, `${input}\n`);
      const path = join(this.opts.pluginDir, "skills", script);
      const { stdout } = await this.opts.exec(this.opts.python, ["-I", path, file, "--json", ...args], { codes: ANSWER_CODES });
      return JSON.parse(stdout);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
