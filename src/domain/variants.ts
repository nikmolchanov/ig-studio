// Trial variants of reels the creator already made: which variant fits a reel,
// and the ffmpeg arguments that make it. Rendering itself runs in src/media.
import { plural } from "./words.ts";

export const VARIANT_KINDS = ["hook", "pacing", "audio", "subtitle", "reshare"] as const;
export type VariantKind = (typeof VARIANT_KINDS)[number];

export interface MediaInfo {
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
}

export interface Suggestion {
  kind: VariantKind;
  reason: string;
}

const DAY_MS = 86_400_000;
/** Younger reels are still finding their audience: too early to rework them. */
const MATURE_DAYS = 3;
const HOOK_SECONDS = 3;
/** A hook this close to the start is already the opening. */
const MIN_HOOK_START = 0.5;
const SPEED = 1.15;
const SHORT_WATCH_MS = 5000;
/** Skip rate that counts as high when the account has no normal yet. */
const DEFAULT_SKIP = 0.75;
const TITLE_MAX = 70;
const CANVAS = { width: 1080, height: 1920 };
const RESHARE_WIDTH = 930;
const ENCODE = ["-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p", "-r", "30", "-movflags", "+faststart"];
const AAC = ["-c:a", "aac", "-b:a", "160k"];

type ReelNumbers = { skipRate: number | null; avgWatchMs: number | null; views: number | null };
type Normal = { skipRate: number | null; views: number | null };

/** A new opening for a reel people skip, a reshare for one whose opening already works (by skip rate, else views). */
function openingKind(row: ReelNumbers, normal: Normal): Suggestion | null {
  if (row.skipRate !== null && row.skipRate >= (normal.skipRate ?? DEFAULT_SKIP))
    return { kind: "hook", reason: "Часто пролистывают в первые 3 секунды: начнём с самого сильного момента." };
  const worked = row.skipRate !== null || (row.views !== null && normal.views !== null && row.views >= normal.views);
  return worked ? { kind: "reshare", reason: "Хук работает: покажем ролик заново на новом фоне, чтобы Instagram не счёл его дубликатом." } : null;
}

/** Which variants fit a reel, judged against the account's normal skip rate and views. */
export function suggestKinds(row: ReelNumbers, normal: Normal, hasAudioLibrary: boolean): Suggestion[] {
  const pacing = row.avgWatchMs !== null && row.avgWatchMs < SHORT_WATCH_MS;
  return [
    openingKind(row, normal),
    pacing ? { kind: "pacing" as const, reason: "В среднем смотрят меньше 5 секунд: ускорим на 15%." } : null,
    hasAudioLibrary ? { kind: "audio" as const, reason: "Новый звук из ваших треков." } : null,
  ].filter((s): s is Suggestion => s !== null);
}

export interface Candidate {
  id: string;
  caption: string;
  postedAt: Date;
  /** Views over the account's median; null when unknown. */
  multiple: number | null;
  trial: boolean;
}

/** Reels worth a variant: grid reels older than three days, not used before, without a skip word; best first. */
export function pickCandidates(rows: Candidate[], opts: { used: Set<string>; skipWords: string[]; count: number; now: Date }): Candidate[] {
  const words = opts.skipWords.map((w) => w.trim().toLowerCase()).filter(Boolean);
  const matureBefore = opts.now.getTime() - MATURE_DAYS * DAY_MS;
  return rows
    .filter((r) => !r.trial && !opts.used.has(r.id) && r.postedAt.getTime() <= matureBefore)
    .filter((r) => !words.some((w) => r.caption.toLowerCase().includes(w)))
    .sort((a, b) => (b.multiple ?? -1) - (a.multiple ?? -1))
    .slice(0, opts.count);
}

/** The three seconds that will open the reel, kept inside the video. */
export function hookWindow(start: number, duration: number, length = HOOK_SECONDS): { start: number; end: number } {
  const from = Math.min(Math.max(0, start), Math.max(0, duration - length));
  return { start: from, end: Math.min(duration, from + length) };
}

export type TextStyle = "caption" | "title";

export interface TextEvent {
  start: number;
  end: number;
  text: string;
  style: TextStyle;
}

/** Whisper marks music and sounds as "[Music]", "(музыка)", "♪ ♪" or "*music*": a whole line of that is not speech. */
const NOT_SPEECH = /^(?:\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|[♪♫\s]+)$/u;

/** A line as shown on screen: trimmed, without the full stop at the end (an ellipsis stays). */
const onScreen = (text: string) => text.replace(/(?<!\.)\.\s*$/, "").trim();

/** Speech recognised in the reel, one event per line. */
export function captionEvents(segments: { start: number; end: number; text: string }[]): TextEvent[] {
  return segments.map((s) => ({ ...s, text: onScreen(s.text), style: "caption" as const })).filter((s) => s.text && !NOT_SPEECH.test(s.text));
}

/** For a reel without speech: the caption's first sentence on screen for the first three seconds. */
export function titleEvent(caption: string, duration: number): TextEvent | null {
  const line = caption.split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith("#"));
  if (!line) return null;
  const sentence = onScreen(line.split(/(?<=[.!?])\s/)[0]!);
  const text = sentence.length > TITLE_MAX ? `${sentence.slice(0, TITLE_MAX - 1)}…` : sentence;
  return { start: 0, end: Math.min(HOOK_SECONDS, duration), text, style: "title" };
}

/**
 * What goes on screen for the subtitle variant: the speech, or, without speech, the caption's first
 * sentence as a title; with a note that says which and why. `speech` is null when it was not recognised.
 */
export function subtitlePlan(
  speech: { start: number; end: number; text: string }[] | null,
  caption: string,
  duration: number,
  tools: { canTranscribe: boolean; hasAudio: boolean },
): { events: TextEvent[]; note: string } {
  const events = captionEvents(speech ?? []);
  if (events.length) return { events, note: `Субтитры по речи: ${events.length} ${plural(events.length, "строка", "строки", "строк")}` };
  const title = titleEvent(caption, duration);
  if (!title) throw new Error("В ролике нет речи, а в подписи нет текста для экрана");
  const why = !tools.canTranscribe && tools.hasAudio ? "Распознавание речи не установлено" : "Речи нет";
  return { events: [title], note: `${why} — на экран вынесен текст-хук из подписи` };
}

export interface TextImage {
  file: string;
  start: number;
  end: number;
  style: TextStyle;
}

export interface RenderInput {
  kind: VariantKind;
  input: string;
  out: string;
  info: MediaInfo;
  /** hook: where the strongest three seconds begin. */
  hookStart?: number;
  /** audio: the new track, and where in it the reel's sound begins (default its start). */
  audio?: string;
  audioStart?: number;
  /** subtitle: the rendered text images. */
  texts?: TextImage[];
  /** subtitle: the picture is a 16:9 frame turned 90° clockwise, so the text turns with it. */
  rotated?: boolean;
}

function hookArgs({ input, out, info, hookStart }: RenderInput): string[] {
  const w = hookWindow(hookStart ?? 0, info.duration);
  if (hookStart === undefined || w.start < MIN_HOOK_START) throw new Error("Самый сильный момент уже в начале — новый хук не нужен");
  const part = (from: number, to: number | null, label: string) =>
    `[0:v]trim=start=${from}${to === null ? "" : `:end=${to}`},setpts=PTS-STARTPTS[${label}]`;
  const graph = [part(w.start, w.end, "h"), part(0, w.start, "b"), part(w.end, null, "a"), "[h][b][a]concat=n=3:v=1:a=0[v]"].join(";");
  // The sound keeps running from the start: only the pictures change order.
  return ["-y", "-i", input, "-filter_complex", graph, "-map", "[v]", "-map", "0:a?", ...ENCODE, ...AAC, "-t", String(info.duration), out];
}

function pacingArgs({ input, out, info }: RenderInput): string[] {
  const video = `[0:v]setpts=PTS/${SPEED}[v]`;
  if (!info.hasAudio) return ["-y", "-i", input, "-filter_complex", video, "-map", "[v]", ...ENCODE, out];
  return ["-y", "-i", input, "-filter_complex", `${video};[0:a]atempo=${SPEED}[s]`, "-map", "[v]", "-map", "[s]", ...ENCODE, ...AAC, out];
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;

function audioArgs({ input, out, info, audio, audioStart = 0 }: RenderInput): string[] {
  if (!audio) throw new Error("Выберите трек для нового звука");
  const trim = `atrim=${audioStart}:${round3(audioStart + info.duration)},asetpts=PTS-STARTPTS`;
  const fade = `[1:a]${trim},afade=t=out:st=${Math.max(0, info.duration - 1)}:d=1[s]`;
  return ["-y", "-i", input, "-i", audio, "-filter_complex", fade, "-map", "0:v", "-map", "[s]", "-c:v", "copy", ...AAC, "-shortest", out];
}

/** Where a text sits: speech near the bottom third, a title near the top. */
const TEXT_Y: Record<TextStyle, string> = { caption: "H*0.72-h/2", title: "H*0.2-h/2" };
/** The same places on a picture turned 90° clockwise, whose top is the frame's right edge. */
const TURNED_X: Record<TextStyle, string> = { caption: "W*0.28-w/2", title: "W*0.8-w/2" };

function subtitleArgs({ input, out, texts = [], rotated = false }: RenderInput): string[] {
  if (!texts.length) throw new Error("Нет текста для субтитров");
  const place = (t: TextImage) => (rotated ? `${TURNED_X[t.style]}:(H-h)/2` : `(W-w)/2:${TEXT_Y[t.style]}`);
  const graph = texts
    .flatMap((t, i) => {
      const [src, img, dst] = [i === 0 ? "0:v" : `v${i}`, `${i + 1}:v`, `v${i + 1}`];
      // A turned picture gets its text turned the same way (transpose=1 is 90° clockwise).
      const turned = rotated ? [`[${img}]transpose=1[r${i + 1}]`] : [];
      return [...turned, `[${src}][${rotated ? `r${i + 1}` : img}]overlay=${place(t)}:enable='between(t,${t.start},${t.end})'[${dst}]`];
    })
    .join(";");
  const images = texts.flatMap((t) => ["-i", t.file]);
  return ["-y", "-i", input, ...images, "-filter_complex", graph, "-map", `[v${texts.length}]`, "-map", "0:a?", ...ENCODE, "-c:a", "copy", out];
}

function reshareArgs({ input, out }: RenderInput): string[] {
  const { width, height } = CANVAS;
  const graph = [
    "[0:v]split[a][b]",
    `[a]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},gblur=sigma=40,eq=brightness=-0.08[bg]`,
    `[b]scale=${RESHARE_WIDTH}:-2:force_original_aspect_ratio=decrease[fg]`,
    "[bg][fg]overlay=(W-w)/2:(H-h)/2[v]",
  ].join(";");
  return ["-y", "-i", input, "-filter_complex", graph, "-map", "[v]", "-map", "0:a?", ...ENCODE, "-c:a", "copy", out];
}

const PLANS: Record<VariantKind, (input: RenderInput) => string[]> = {
  hook: hookArgs,
  pacing: pacingArgs,
  audio: audioArgs,
  subtitle: subtitleArgs,
  reshare: reshareArgs,
};

/** The ffmpeg arguments for one variant. Throws, in words for the user, when the variant cannot be made. */
export function renderPlan(input: RenderInput): string[] {
  return PLANS[input.kind](input);
}
