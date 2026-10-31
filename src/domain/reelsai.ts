// Reels AI: Claude looks at frames of the account's best, middle and worst reels and says what works.
import { z, type ZodType } from "zod";
import type { VideoFacts } from "./signals.ts";
import type { Surface } from "./types.ts";
import { plural } from "./words.ts";

const DAY_MS = 86_400_000;
const PERIOD_DAYS = 90;
/** The first seconds decide whether a reel is skipped, so they get a frame every half second. */
const OPENING_TIMES = [0, 0.5, 1, 1.5, 2, 3];

export type Group = "top" | "middle" | "bottom";
const GROUP_NAMES: Record<Group, [string, string]> = { top: ["лучших", "Лучшие"], middle: ["средних", "Средние"], bottom: ["худших", "Худшие"] };

export interface ReviewRow {
  id: string;
  caption: string;
  permalink: string;
  postedAt: Date;
  views: number | null;
  reach: number | null;
  skipRate: number | null;
  avgWatchMs: number | null;
  trial: boolean;
  surface: Surface;
}

export interface Pick {
  group: Group;
  row: ReviewRow;
}

/** Up to `perGroup` reels from the top, the middle and the bottom by views; grid reels of the last 90 days only. */
export function pickForReview(rows: ReviewRow[], now: Date, perGroup: number): Pick[] {
  const from = now.getTime() - PERIOD_DAYS * DAY_MS;
  const ranked = rows
    .filter((r) => r.surface === "REELS" && !r.trial && r.views !== null && r.postedAt.getTime() >= from)
    .sort((a, b) => b.views! - a.views!);
  const per = Math.min(perGroup, Math.floor(ranked.length / 3));
  if (per === 0) return [];
  const middle = Math.floor((ranked.length - per) / 2);
  const group = (name: Group, list: ReviewRow[]) => list.map((row) => ({ group: name, row }));
  return [...group("top", ranked.slice(0, per)), ...group("middle", ranked.slice(middle, middle + per)), ...group("bottom", ranked.slice(-per))];
}

/** Moments to take frames at: the opening closely, then evenly to the end, at most `max`. */
export function frameTimes(duration: number, max: number): number[] {
  const opening = OPENING_TIMES.filter((t) => t < duration).slice(0, max);
  const rest = max - opening.length;
  const last = duration - 0.5;
  const from = OPENING_TIMES.at(-1)!;
  if (rest <= 0 || last <= from) return opening;
  const step = (last - from) / rest;
  return [...opening, ...Array.from({ length: rest }, (_, i) => Math.round((from + step * (i + 1)) * 10) / 10)];
}

export interface Frame {
  file: string;
  at: number;
}

const firstLine = (caption: string) => caption.split("\n")[0]!.trim() || "без подписи";
const frameList = (frames: Frame[]) => frames.map((f) => `- ${f.file} (${f.at} с)`).join("\n");

export const reelAnalysisSchema = z.object({
  hook: z.string(),
  hookScore: z.number().min(0).max(10),
  pacing: z.string(),
  visuals: z.string(),
  onScreenText: z.string(),
  verdict: z.string(),
  fix: z.string(),
});
export type ReelAnalysis = z.infer<typeof reelAnalysisSchema>;

export const summarySchema = z.object({ working: z.array(z.string()), notWorking: z.array(z.string()), next: z.array(z.string()) });
export type ReelsSummary = z.infer<typeof summarySchema>;

export const hookChoiceSchema = z.object({ start: z.number().min(0), reason: z.string() });

function numbers(row: ReviewRow, medianViews: number | null): string {
  const parts = [row.views === null ? "просмотры неизвестны" : `${row.views} просмотров`];
  if (row.views !== null && medianViews) parts.push(`×${(row.views / medianViews).toFixed(1)} от медианы аккаунта`);
  if (row.skipRate !== null) parts.push(`skip rate ${Math.round(row.skipRate * 100)}%`);
  if (row.avgWatchMs !== null) parts.push(`средний просмотр ${(row.avgWatchMs / 1000).toFixed(1)} с`);
  return parts.join(", ");
}

const SPEECH = { true: "есть речь", false: "речи нет", null: "речь не проверялась" } as const;

/** What ffmpeg and whisper measured, so Claude does not have to judge the pace from stills. */
function measured(f: VideoFacts): string {
  const cut = f.firstCut === null ? "склеек нет" : `первая склейка на ${f.firstCut} с`;
  return `Измерено: ${f.shots} ${plural(f.shots, "план", "плана", "планов")}, средний ${f.avgShot} с, самый длинный ${f.longestShot} с, ${cut}; ${SPEECH[String(f.speech) as keyof typeof SPEECH]}.`;
}

/** One reel, one question: what the frames show about its hook, pace and pictures, and how to fix it. */
export function reelPrompt({ group, row, medianViews, frames, facts }: { group: Group; row: ReviewRow; medianViews: number | null; frames: Frame[]; facts?: VideoFacts }): string {
  return [
    `Это один из ${GROUP_NAMES[group][0]} рилсов аккаунта за 90 дней: ${numbers(row, medianViews)}.`,
    `Подпись: «${firstLine(row.caption)}».`,
    ...(facts ? [measured(facts)] : []),
    "Прочитай кадры из этой папки (время от начала ролика):",
    frameList(frames),
    "Оцени по кадрам, почему рилс сработал так, как сработал: первый кадр и первые 3 секунды, темп смены планов, картинку, текст на экране.",
    'Ответь только JSON, по-русски, коротко: {"hook": "...", "hookScore": 0-10, "pacing": "...", "visuals": "...", "onScreenText": "...", "verdict": "главная причина результата", "fix": "что сделать иначе"}',
  ].join("\n");
}

/** Which three seconds would open the reel best. */
export function hookPrompt(caption: string, frames: Frame[]): string {
  return [
    `Рилс «${firstLine(caption)}» часто пролистывают в первые 3 секунды. Ролик перемонтируют: самый сильный момент поставят в начало.`,
    "Прочитай кадры из этой папки (время от начала ролика):",
    frameList(frames),
    "Выбери, с какой секунды начинаются самые цепляющие 3 секунды: необычный ракурс, масштаб, движение, что-то, что останавливает палец.",
    'Ответь только JSON: {"start": секунды, "reason": "почему этот момент, по-русски"}',
  ].join("\n");
}

/** What the best reels share that the worst lack, from the per-reel verdicts. */
export function summaryPrompt(items: { group: Group; caption: string; verdict: string }[]): string {
  const block = (g: Group) => [`${GROUP_NAMES[g][1]}:`, ...items.filter((i) => i.group === g).map((i) => `- ${firstLine(i.caption)}: ${i.verdict}`)].join("\n");
  return [
    "Вот разборы рилсов одного аккаунта, по группам.",
    block("top"),
    block("middle"),
    block("bottom"),
    "Сравни группы: что общего у лучших, чего не хватает худшим, что снимать и монтировать дальше.",
    'Ответь только JSON, по-русски, по 2–4 коротких пункта: {"working": [...], "notWorking": [...], "next": [...]}',
  ].join("\n\n");
}

/** The JSON object in Claude's answer, checked against `schema`; Claude often wraps it in a fenced block. */
export function parseJsonAnswer<T>(text: string, schema: ZodType<T>): T {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  try {
    return schema.parse(JSON.parse(text.slice(start, end + 1)));
  } catch {
    throw new Error("Claude ответил не в том формате, попробуйте ещё раз");
  }
}
