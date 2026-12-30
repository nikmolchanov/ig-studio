// Video work through command line tools: ffprobe, ffmpeg, a small Swift text renderer, whisper and librosa.
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { parseKeyframes } from "../domain/cuts.ts";
import { parseEncoders, parseShotStats, type ShotStats } from "../domain/montage.ts";
import type { Frame } from "../domain/reelsai.ts";
import type { Rhythm } from "../domain/rhythm.ts";
import { parseSignals, type FrameSignal } from "../domain/signals.ts";
import type { MediaInfo, TextStyle } from "../domain/variants.ts";
import type { Exec } from "./exec.ts";

export interface MediaTools {
  ffmpeg: string;
  ffprobe: string;
  swiftc: string;
  /** The Swift source of the text renderer, compiled on first use into textBinary. */
  textSource: string;
  textBinary: string;
  /** Python of the venv with pywhispercpp, or null when speech recognition is not installed. */
  whisperPython: string | null;
  whisperModel: string | null;
  transcribeScript: string;
  /** Python of the venv with librosa, or null when rhythm measuring is not installed. */
  rhythmPython: string | null;
  rhythmScript: string;
  /** Python of the venv with OpenCV, or null when measuring how steady a clip is is not installed. */
  shotsPython: string | null;
  shotsScript: string;
  /** LosslessCut.app, or null when it is not installed. */
  losslessCut: string | null;
}

const FRAME_WIDTH = 360;
/** scdet's score for a real cut in drone footage is ~9–12, noise stays under 1; 10 missed real cuts. */
const CUT_THRESHOLD = 5;
const SIGNAL_FILTERS = `scale=320:-2,signalstats,scdet=threshold=${CUT_THRESHOLD},metadata=mode=print:file=-`;
/** librosa's own rate: enough for beats, a quarter of the work of 44.1 kHz. */
const RHYTHM_RATE = 22050;
/** Font sizes for a 1080-wide video; narrower videos get them scaled down. */
const FONT_SIZE: Record<TextStyle, number> = { title: 78, caption: 58 };
const BASE_WIDTH = 1080;

const probeSchema = z.object({
  streams: z.array(z.object({ codec_type: z.string(), width: z.number().optional(), height: z.number().optional() })),
  format: z.object({ duration: z.coerce.number() }),
});
const segmentsSchema = z.array(z.object({ start: z.number(), end: z.number(), text: z.string() }));
export type Segment = z.infer<typeof segmentsSchema>[number];
const rhythmSchema = z.object({ duration: z.number(), tempo: z.number(), beats: z.array(z.number()), energy: z.array(z.number()), step: z.number().positive() });

const displaySchema = z.object({
  streams: z.array(
    z.object({
      codec_type: z.string(),
      width: z.number().optional(),
      height: z.number().optional(),
      side_data_list: z.array(z.object({ rotation: z.coerce.number().optional() })).optional(),
      tags: z.object({ rotate: z.coerce.number().optional() }).optional(),
    }),
  ),
});

function onItsSide(video: z.infer<typeof displaySchema>["streams"][number]): boolean {
  const rotation = video.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? video.tags?.rotate ?? 0;
  return Math.abs(rotation) % 180 === 90;
}

/** The picture's size as players show it: a phone or drone clip stored on its side carries a 90° rotation. */
export function parseDisplaySize(json: string): { width: number; height: number } {
  const video = displaySchema.parse(JSON.parse(json)).streams.find((s) => s.codec_type === "video");
  if (!video?.width || !video.height) throw new Error("В файле нет видео");
  return onItsSide(video) ? { width: video.height, height: video.width } : { width: video.width, height: video.height };
}

export function parseProbe(json: string): MediaInfo {
  const p = probeSchema.parse(JSON.parse(json));
  const video = p.streams.find((s) => s.codec_type === "video");
  if (!video?.width || !video.height) throw new Error("В файле нет видео");
  return { duration: p.format.duration, width: video.width, height: video.height, hasAudio: p.streams.some((s) => s.codec_type === "audio") };
}

export class Media {
  private readonly tools: MediaTools;
  private readonly exec: Exec;
  private readonly fetch: typeof fetch;

  constructor(tools: MediaTools, exec: Exec, fetchFn: typeof fetch) {
    this.tools = tools;
    this.exec = exec;
    this.fetch = fetchFn;
  }

  get canTranscribe(): boolean {
    return this.tools.whisperPython !== null && this.tools.whisperModel !== null;
  }

  get canMeasureRhythm(): boolean {
    return this.tools.rhythmPython !== null;
  }

  get canMeasureShots(): boolean {
    return this.tools.shotsPython !== null;
  }

  private encoderList: Promise<Set<string>> | null = null;

  /** The encoders this ffmpeg has (VideoToolbox, ProRes…), asked once. */
  encoders(): Promise<Set<string>> {
    this.encoderList ??= this.exec(this.tools.ffmpeg, ["-hide_banner", "-encoders"]).then(({ stdout }) => parseEncoders(stdout));
    return this.encoderList;
  }

  async displaySize(file: string): Promise<{ width: number; height: number }> {
    const { stdout } = await this.exec(this.tools.ffprobe, ["-v", "error", "-select_streams", "v:0", "-print_format", "json", "-show_streams", file]);
    return parseDisplaySize(stdout);
  }

  /** How many video frames a file has, counted from its packets without decoding. */
  async frameCount(file: string): Promise<number> {
    const { stdout } = await this.exec(this.tools.ffprobe, ["-v", "error", "-count_packets", "-select_streams", "v:0", "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", file]);
    return Number(stdout.trim());
  }

  /**
   * How steady a clip is every half second (rotation, movement, cuts), or null when OpenCV is not installed.
   * OpenCV reads a small copy that ffmpeg makes on the graphics chip, so a 4K clip is not decoded twice.
   */
  async shots(file: string, dir: string): Promise<ShotStats[] | null> {
    if (!this.canMeasureShots) return null;
    const small = join(dir, "shots.mp4");
    await this.exec(this.tools.ffmpeg, ["-y", "-hwaccel", "videotoolbox", "-i", file, "-vf", "scale=320:-2,fps=25", "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", small]);
    const { stdout } = await this.exec(this.tools.shotsPython!, ["-I", this.tools.shotsScript, small]);
    return parseShotStats(stdout.trim().split("\n").at(-1) ?? "");
  }

  async probe(file: string): Promise<MediaInfo> {
    const { stdout } = await this.exec(this.tools.ffprobe, ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", file]);
    return parseProbe(stdout);
  }

  /** One small JPEG per moment, named f00.jpg, f01.jpg… in `dir`. */
  async frames(file: string, times: number[], dir: string): Promise<Frame[]> {
    const frames: Frame[] = [];
    for (const [i, at] of times.entries()) {
      const name = `f${String(i).padStart(2, "0")}.jpg`;
      await this.exec(this.tools.ffmpeg, ["-y", "-ss", String(at), "-i", file, "-frames:v", "1", "-vf", `scale=${FRAME_WIDTH}:-2`, "-q:v", "4", join(dir, name)]);
      frames.push({ file: name, at });
    }
    return frames;
  }

  /** Motion, colour, brightness and scene cuts of every frame, in one pass. */
  async signals(file: string): Promise<FrameSignal[]> {
    const { stdout } = await this.exec(this.tools.ffmpeg, ["-hide_banner", "-loglevel", "error", "-nostdin", "-i", file, "-vf", SIGNAL_FILTERS, "-an", "-f", "null", "-"]);
    return parseSignals(stdout);
  }

  /**
   * The same for long footage, on its keyframes only (about one a second in a DJI clip) and decoded by the
   * graphics chip: a five-minute 4K clip takes seconds instead of minutes.
   */
  async footageSignals(file: string): Promise<FrameSignal[]> {
    const args = ["-hide_banner", "-loglevel", "error", "-nostdin", "-hwaccel", "videotoolbox", "-skip_frame", "nokey", "-i", file, "-vf", SIGNAL_FILTERS, "-an", "-f", "null", "-"];
    return parseSignals((await this.exec(this.tools.ffmpeg, args)).stdout);
  }

  /** Where the keyframes are, read from the packet list without decoding a frame. */
  async keyframes(file: string): Promise<number[]> {
    const { stdout } = await this.exec(this.tools.ffprobe, ["-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time,flags", "-of", "csv=p=0", file]);
    return parseKeyframes(stdout);
  }

  /** A track's tempo, beats and loudness, or null when librosa is not installed. */
  async rhythm(file: string, dir: string): Promise<Rhythm | null> {
    if (!this.canMeasureRhythm) return null;
    // ffmpeg reads any format; librosa then only needs a plain WAV.
    const wav = join(dir, "track.wav");
    await this.exec(this.tools.ffmpeg, ["-y", "-i", file, "-vn", "-ac", "1", "-ar", String(RHYTHM_RATE), wav]);
    const { stdout } = await this.exec(this.tools.rhythmPython!, ["-I", this.tools.rhythmScript, wav]);
    return rhythmSchema.parse(JSON.parse(stdout.trim().split("\n").at(-1) ?? ""));
  }

  async render(args: string[]): Promise<void> {
    await this.exec(this.tools.ffmpeg, args);
  }

  async download(url: string, file: string): Promise<void> {
    const response = await this.fetch(url);
    if (!response.ok) throw new Error(`Не удалось скачать видео: HTTP ${response.status}`);
    writeFileSync(file, Buffer.from(await response.arrayBuffer()));
  }

  /** The speech in a video, or null when speech recognition is not installed. */
  async transcribe(file: string, dir: string): Promise<Segment[] | null> {
    if (!this.canTranscribe) return null;
    const wav = join(dir, "speech.wav");
    await this.exec(this.tools.ffmpeg, ["-y", "-i", file, "-vn", "-ar", "16000", "-ac", "1", wav]);
    const { stdout } = await this.exec(this.tools.whisperPython!, ["-I", this.tools.transcribeScript, this.tools.whisperModel!, wav]);
    // pywhispercpp logs to stdout too; the answer is the last line.
    const last = stdout.trim().split("\n").at(-1) ?? "";
    return segmentsSchema.parse(JSON.parse(last));
  }

  /** A transparent PNG as wide as the video, with `text` drawn in the system font. */
  async textImage(text: string, style: TextStyle, out: string, width: number): Promise<void> {
    await this.ensureTextTool();
    const size = Math.round((FONT_SIZE[style] * width) / BASE_WIDTH);
    await this.exec(this.tools.textBinary, [out, String(width), String(size), style, text]);
  }

  /** Compiles the text renderer when it is missing or older than its source, so a change to the source takes effect. */
  private async ensureTextTool(): Promise<void> {
    const { textSource, textBinary } = this.tools;
    if (existsSync(textBinary) && statSync(textBinary).mtimeMs >= statSync(textSource).mtimeMs) return;
    mkdirSync(dirname(this.tools.textBinary), { recursive: true });
    await this.exec(this.tools.swiftc, ["-O", this.tools.textSource, "-o", this.tools.textBinary]);
  }
}
