// A reel cut from many clips to a music track, built the fast way without losing quality: the edit list says
// which piece of which clip goes where on the beat grid; each piece is cut once into a lossless intermediate,
// reused while it stays the same; the reel is then encoded once, on the Mac's graphics chip when it can.
import { createHash } from "node:crypto";
import { z } from "zod";

export interface EdlRow {
  id: string;
  /** Country, place: for the user, not for the render. */
  tag: string;
  source: string;
  /** Where the piece starts in its clip, in seconds. */
  at: number;
  /** Length in beat-grid units (the first row's length is `leadFrames` instead). */
  units: number;
  /** Centre of the 9:16 crop of a landscape clip, 0 (left) to 1 (right). */
  cropX: number;
}

export interface Edl {
  fps: number;
  /** One grid unit in frames, e.g. half a bar: 60 / BPM × 2 × fps. */
  unitFrames: number;
  /** The hook's length in frames; 0 when the first row is on the grid too. */
  leadFrames: number;
  audio: string | null;
  audioStart: number;
  rows: EdlRow[];
}

export interface Shot {
  row: EdlRow;
  start: number;
  frames: number;
}

export interface Overlay {
  image: string;
  start: number;
  end: number;
  fadeIn: number;
  fadeOut: number;
}

export type Codec = "h264" | "hevc";

export const WIDTH = 2160;
export const HEIGHT = 3840;
/** 4K masters for Instagram and YouTube alike; YouTube asks 35–45 Mb/s for 4K30, so this never starves it. */
export const BITRATE: Record<Codec, string> = { h264: "100M", hevc: "80M" };
const MAX_ROWS = 200;
/** An intermediate covers its piece and a little more, so a piece that moves on the grid keeps it. */
const MARGIN = 0.2;
const AUDIO_FADE_IN = 0.05;
const AUDIO_FADE_OUT = 0.6;

const headerSchema = z.object({
  fps: z.coerce.number().int().min(1).max(120).default(30),
  unit_frames: z.coerce.number().positive(),
  lead_frames: z.coerce.number().int().min(0).default(0),
  audio: z.string().min(1).nullable().default(null),
  audio_start: z.coerce.number().min(0).default(0),
});
const rowSchema = z.object({
  id: z.string().min(1),
  tag: z.string(),
  source: z.string().min(1),
  at: z.coerce.number().min(0),
  units: z.coerce.number().int().min(1),
  cropX: z.coerce.number().min(0).max(1),
});

/** `# key=value key2=value with spaces` → pairs; a value runs up to the next ` key=`. */
function headerPairs(line: string): [string, string][] {
  return [...line.matchAll(/(\w+)=(.*?)(?=\s+\w+=|$)/g)].map((m) => [m[1]!, m[2]!.trim()]);
}

/** The edit list as written in edl.tsv: `# key=value` lines, then `id tag source at units [cropX]` rows. */
export function parseEdl(text: string): Edl {
  const lines = text.split("\n").filter((l) => l.trim() !== "");
  const header = headerSchema.safeParse(Object.fromEntries(lines.filter((l) => l.startsWith("#")).flatMap(headerPairs)));
  if (!header.success) throw new Error("В шапке монтажного листа нужен unit_frames — длина доли в кадрах");
  const rows = lines
    .filter((l) => !l.startsWith("#"))
    .map((line, i) => {
      const [id, tag, source, at, units, cropX] = line.split("\t");
      const row = rowSchema.safeParse({ id, tag, source, at, units, cropX: cropX || 0.5 });
      if (!row.success) throw new Error(`Строка ${i + 1} монтажного листа: нужны id, метка, файл, начало, доли и центр кадра`);
      return row.data;
    });
  if (!rows.length) throw new Error("В монтажном листе нет ни одного куска");
  if (rows.length > MAX_ROWS) throw new Error(`Не больше ${MAX_ROWS} кусков в одном рилсе`);
  const h = header.data;
  return { fps: h.fps, unitFrames: h.unit_frames, leadFrames: h.lead_frames, audio: h.audio, audioStart: h.audio_start, rows };
}

/** Where each row sits on the grid. Every boundary is rounded on its own, so the rows never drift off the beat. */
export function layout(edl: Edl): Shot[] {
  let units = 0;
  return edl.rows.map((row, i) => {
    if (i === 0 && edl.leadFrames > 0) return { row, start: 0, frames: edl.leadFrames };
    const start = edl.leadFrames + Math.round(units * edl.unitFrames);
    units += row.units;
    return { row, start, frames: edl.leadFrames + Math.round(units * edl.unitFrames) - start };
  });
}

export const totalFrames = (shots: Shot[]): number => shots.reduce((n, s) => n + s.frames, 0);

/** Seconds an intermediate covers: the same for 28 and 29 frames, so a row moved on the grid keeps its file. */
export function coverLength(frames: number, fps: number): number {
  return Math.round((Math.ceil(((frames + 1) / fps) * 10) / 10 + MARGIN) * 10) / 10;
}

/** The intermediate's file name: what it was cut from and how. */
export function intermediateKey(source: string, size: number, at: number, cropX: number, length: number): string {
  return createHash("sha1").update(`${source}|${size}|${at.toFixed(3)}|${cropX.toFixed(3)}|${length.toFixed(1)}`).digest("hex").slice(0, 16);
}

/** A landscape frame cut to 9:16 around cropX, kept inside the frame; null for a portrait one. */
export function cropFilter(width: number, height: number, cropX: number): string | null {
  if (width <= height) return null;
  const cut = Math.round((height * 9) / 16 / 2) * 2;
  const x = Math.round(Math.min(Math.max(0, width * cropX - cut / 2), width - cut));
  return `crop=${cut}:${height}:${x}:0`;
}

/** The encoder names in `ffmpeg -encoders`. */
export function parseEncoders(text: string): Set<string> {
  return new Set([...text.matchAll(/^\s*[VAS][.\w]{5}\s+(\S+)/gm)].map((m) => m[1]!));
}

/** Lossless intermediates: ProRes on the graphics chip, else all-intra lossless H.264. Both cut at any frame. */
export function intermediateCodec(encoders: Set<string>): string[] {
  if (encoders.has("prores_videotoolbox")) return ["-c:v", "prores_videotoolbox", "-profile:v", "standard"];
  return ["-c:v", "libx264", "-preset", "ultrafast", "-qp", "0", "-g", "1", "-pix_fmt", "yuv420p"];
}

/** Its time is counted from its own first frame: a start between two frames would leave a gap, and the join would drop the last frame. */
export function intermediateArgs(input: string, at: number, length: number, crop: string | null, fps: number, encoders: Set<string>, out: string): string[] {
  const filters = [...(crop ? [crop] : []), `scale=${WIDTH}:${HEIGHT}:flags=lanczos`, "setsar=1", "setpts=PTS-STARTPTS", `fps=${fps}`].join(",");
  return ["-y", "-ss", String(at), "-i", input, "-t", String(length), "-vf", filters, ...intermediateCodec(encoders), "-an", out];
}

/** The concat list: each intermediate up to its last frame (half a frame early, so the next is never taken). */
export function montageList(pieces: { file: string; frames: number }[], fps: number): string {
  return pieces.map((p) => `file '${p.file.replaceAll("'", "'\\''")}'\noutpoint ${((p.frames - 0.5) / fps).toFixed(6)}\n`).join("");
}

/** A frame number, or `cNN` (the start of row NN) or `cNNe` (its end). */
export function frameAt(token: string, shots: Shot[]): number {
  const t = token.trim();
  const m = /^c(.+?)(e?)$/.exec(t);
  if (!m) {
    if (!/^\d+$/.test(t)) throw new Error(`Не понимаю время текста: ${token}`);
    return Number(t);
  }
  const shot = shots.find((s) => s.row.id === m[1]);
  if (!shot) throw new Error(`Нет куска ${m[1]} для текста`);
  return shot.start + (m[2] ? shot.frames : 0);
}

/** overlays.tsv: `image start end fadeIn fadeOut` per line; `#` lines are comments. */
export function parseOverlays(text: string, shots: Shot[]): Overlay[] {
  return text
    .split("\n")
    .filter((l) => l.trim() !== "" && !l.startsWith("#"))
    .map((line) => {
      const [image, start, end, fadeIn, fadeOut] = line.split("\t");
      return { image: image!, start: frameAt(start ?? "0", shots), end: frameAt(end ?? "0", shots), fadeIn: Number(fadeIn) || 0, fadeOut: Number(fadeOut) || 0 };
    });
}

export function masterCodec(codec: Codec, encoders: Set<string>): string[] {
  const rate = BITRATE[codec];
  if (codec === "hevc") {
    // An Intel ffmpeg under Rosetta lists this encoder but gets no HEVC from the chip: -allow_sw lets Apple's software one step in.
    const enc = encoders.has("hevc_videotoolbox") ? ["-c:v", "hevc_videotoolbox", "-allow_sw", "1"] : ["-c:v", "libx265", "-preset", "medium"];
    return [...enc, "-tag:v", "hvc1", "-b:v", rate];
  }
  if (encoders.has("h264_videotoolbox")) return ["-c:v", "h264_videotoolbox", "-profile:v", "high", "-b:v", rate];
  return ["-c:v", "libx264", "-preset", "medium", "-profile:v", "high", "-b:v", rate, "-maxrate", rate, "-bufsize", `${parseInt(rate, 10) * 2}M`];
}

function overlayChain(overlays: Overlay[], fps: number, first: number): { inputs: string[]; filters: string[]; last: string } {
  const inputs: string[] = [];
  const filters: string[] = [];
  let last = "b0";
  overlays.forEach((o, i) => {
    const [from, to] = [o.start / fps, o.end / fps];
    inputs.push("-loop", "1", "-framerate", String(fps), "-t", (to - from).toFixed(4), "-i", o.image);
    const fadeIn = o.fadeIn > 0 ? `,fade=t=in:st=${from.toFixed(4)}:d=${o.fadeIn}:alpha=1` : "";
    const fadeOut = o.fadeOut > 0 ? `,fade=t=out:st=${(to - o.fadeOut).toFixed(4)}:d=${o.fadeOut}:alpha=1` : "";
    filters.push(`[${first + i}:v]format=rgba,setpts=PTS-STARTPTS+${from.toFixed(4)}/TB${fadeIn}${fadeOut}[o${i}]`, `[${last}][o${i}]overlay=0:0:eof_action=pass[b${i + 1}]`);
    last = `b${i + 1}`;
  });
  return { inputs, filters, last };
}

export interface MasterPlan {
  list: string;
  frames: number;
  fps: number;
  overlays: Overlay[];
  audio: { file: string; start: number } | null;
  codec: Codec;
  encoders: Set<string>;
  out: string;
}

/** One encode for the whole reel: the joined intermediates, the text images and the track. */
export function masterArgs(p: MasterPlan): string[] {
  const seconds = p.frames / p.fps;
  const chain = overlayChain(p.overlays, p.fps, 1);
  const filters = [`[0:v]setpts=N/${p.fps}/TB,format=yuv420p[b0]`, ...chain.filters];
  const audioIn = p.audio ? ["-ss", String(p.audio.start), "-t", seconds.toFixed(4), "-i", p.audio.file] : [];
  const audioMap: string[] = [];
  if (p.audio) {
    filters.push(`[${1 + p.overlays.length}:a]afade=t=in:d=${AUDIO_FADE_IN},afade=t=out:st=${(seconds - AUDIO_FADE_OUT).toFixed(3)}:d=${AUDIO_FADE_OUT}[aout]`);
    audioMap.push("-map", "[aout]", "-c:a", "aac", "-b:a", "320k", "-ar", "48000");
  }
  return [
    "-y", "-f", "concat", "-safe", "0", "-i", p.list, ...chain.inputs, ...audioIn,
    "-filter_complex", filters.join(";"), "-map", `[${chain.last}]`, ...audioMap,
    ...masterCodec(p.codec, p.encoders), "-pix_fmt", "yuv420p", "-r", String(p.fps), "-frames:v", String(p.frames),
    "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-movflags", "+faststart", p.out,
  ];
}

/** The next free version name in out/: reel_4k_v1.mp4, v2… Earlier versions are never overwritten. */
export function nextMaster(name: string, taken: string[]): string {
  const versions = taken.map((f) => new RegExp(`^${name}_4k_v(\\d+)\\.mp4$`).exec(f)?.[1]).filter(Boolean).map(Number);
  return `${name}_4k_v${Math.max(0, ...versions) + 1}.mp4`;
}

export interface ShotStats {
  /** Seconds into the clip, every half second. */
  t: number;
  /** How fast the picture turns, degrees a second. */
  rotation: number;
  /** How far the picture moves, pixels a frame at 320 px wide. */
  motion: number;
  cut: boolean;
}

const statsSchema = z.array(z.object({ t: z.number(), rotation: z.number(), motion: z.number(), cut: z.boolean() }));

export const parseShotStats = (json: string): ShotStats[] => statsSchema.parse(JSON.parse(json));

/** Turning faster than this shows as a spin in a short piece; drone orbits that looked bad ran at 2–5 °/s. */
export const STEADY_ROTATION = 1;

/**
 * Stretches of at least `length` seconds with no cut and the picture turning slower than STEADY_ROTATION:
 * pieces that hold still on screen. Longest first.
 */
export function steadyStretches(stats: ShotStats[], length: number): { start: number; end: number }[] {
  const runs: { start: number; end: number }[] = [];
  stats.forEach((s, i) => {
    if (s.cut || s.rotation >= STEADY_ROTATION) return;
    const end = stats[i + 1]?.t ?? s.t + 0.5;
    const last = runs.at(-1);
    if (last?.end === s.t) last.end = end;
    else runs.push({ start: s.t, end });
  });
  return runs.filter((r) => r.end - r.start >= length).sort((a, b) => b.end - b.start - (a.end - a.start));
}
