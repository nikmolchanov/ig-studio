// Lossless cutting, the way LosslessCut does it: ffmpeg copies the picture and sound as they are, so a
// piece of a long drone clip is cut in seconds and loses nothing. A copied piece can only start on a
// keyframe, so it starts on the keyframe at or before the asked time. Also LosslessCut's project file,
// so the pieces can be finished in its window.
import { median } from "./metrics.ts";

export interface Segment {
  start: number;
  end: number;
}

export interface Cut extends Segment {
  /** Where the user asked the piece to start; `start` is the keyframe it really starts on. */
  asked: number;
}

export const MAX_SEGMENTS = 20;
/** What Instagram's Content Publishing API takes in a reel. */
const IG_MAX_WIDTH = 1920;
const IG_MAX_MBPS = 25;
const MIN_LENGTH = 0.5;
/** An end this little past the video is its end: the player's last moment is not always the file's. */
const END_SLACK = 0.05;
const EPS = 1e-6;

const round3 = (x: number) => Math.round(x * 1000) / 1000;

/** ffprobe's packet list (`pts_time,flags`) as the keyframes' times, in order, once each. */
export function parseKeyframes(csv: string): number[] {
  const times = csv
    .split("\n")
    .map((line) => line.split(","))
    .filter(([time, flags]) => flags?.includes("K") && time !== "N/A")
    .map(([time]) => Number(time));
  return [...new Set(times)].sort((a, b) => a - b);
}

export function keyframeAtOrBefore(keyframes: number[], t: number): number {
  return keyframes.findLast((k) => k <= t + EPS) ?? 0;
}

/** The usual gap between keyframes: how far before the asked time a piece may start. */
export function keyInterval(keyframes: number[]): number | null {
  return median(keyframes.slice(1).map((k, i) => k - keyframes[i]!));
}

/** The pieces to cut, each from its keyframe. Throws, in words for the user, on pieces that cannot be cut. */
export function planCuts(segments: Segment[], keyframes: number[], duration: number): Cut[] {
  if (!segments.length) throw new Error("Отметьте хотя бы один кусок");
  if (segments.length > MAX_SEGMENTS) throw new Error(`Не больше ${MAX_SEGMENTS} кусков за раз`);
  return segments.map((s, i) => {
    if (s.start < 0 || s.end > duration + END_SLACK) throw new Error(`Кусок ${i + 1} выходит за видео`);
    const end = Math.min(s.end, duration);
    if (end - s.start < MIN_LENGTH - EPS) throw new Error(`Кусок ${i + 1} короче 0,5 с`);
    return { start: keyframeAtOrBefore(keyframes, s.start), end, asked: s.start };
  });
}

/** ffmpeg arguments that copy one piece: the first video stream and any sound (DJI's data tracks stay behind). */
export function cutArgs(input: string, cut: Cut, out: string): string[] {
  return ["-y", "-ss", String(cut.start), "-i", input, "-t", String(round3(cut.end - cut.start)), "-map", "0:v:0", "-map", "0:a?", "-c", "copy", "-avoid_negative_ts", "make_zero", "-movflags", "+faststart", out];
}

/** ffmpeg's concat list: one quoted path a line, a quote inside written as '\''. */
export function concatList(files: string[]): string {
  return files.map((f) => `file '${f.replaceAll("'", "'\\''")}'\n`).join("");
}

export function concatArgs(list: string, out: string): string[] {
  return ["-y", "-f", "concat", "-safe", "0", "-i", list, "-map", "0", "-c", "copy", "-movflags", "+faststart", out];
}

/** A LosslessCut project (JSON is valid JSON5): it opens the video with these pieces marked. */
export function projectFile(mediaFileName: string, segments: Segment[]): string {
  const cutSegments = segments.map((s, i) => ({ start: s.start, end: s.end, name: `Кусок ${i + 1}` }));
  return JSON.stringify({ version: 2, mediaFileName, cutSegments }, null, 2);
}

/**
 * Why Instagram's publishing API would refuse this video, or null when it would take it. A lossless piece
 * keeps its source's size and bitrate, so a piece of 4K drone footage is material for editing, not a post.
 */
export function instagramMisfit(width: number, bytes: number, duration: number): string | null {
  const mbps = (bytes * 8) / duration / 1e6;
  const problems = [
    width > IG_MAX_WIDTH ? `${width} px в ширину (можно до ${IG_MAX_WIDTH})` : null,
    mbps > IG_MAX_MBPS ? `${Math.round(mbps)} Мбит/с (можно до ${IG_MAX_MBPS})` : null,
  ].filter(Boolean);
  return problems.length ? `Для публикации через Instagram это слишком: ${problems.join(", ")}` : null;
}

/** `name`, or name-2, name-3… when taken. */
export function freeName(name: string, taken: Set<string>): string {
  const dot = name.lastIndexOf(".");
  const [stem, ext] = [name.slice(0, dot), name.slice(dot)];
  let candidate = name;
  for (let n = 2; taken.has(candidate); n++) candidate = `${stem}-${n}${ext}`;
  return candidate;
}
