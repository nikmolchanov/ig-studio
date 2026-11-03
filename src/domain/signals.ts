// What ffmpeg measures in a video, frame by frame: motion, colour, brightness and scene cuts.
// Claude gets these as facts instead of guessing the pace from stills, and only the promising moments to look at.

export interface FrameSignal {
  t: number;
  /** Mean change of brightness from the previous frame (signalstats YDIF): motion. */
  motion: number;
  /** Mean saturation (signalstats SATAVG): how colourful. */
  saturation: number;
  /** Mean brightness (signalstats YAVG). */
  brightness: number;
  /** A scene cut lands on this frame (scdet). */
  cut: boolean;
}

const FRAME = /^frame:\d+\s+pts:\S+\s+pts_time:(\S+)/;
const STAT = /^lavfi\.(signalstats\.YAVG|signalstats\.SATAVG|signalstats\.YDIF|scd\.time)=(\S+)/;
const FIELDS: Record<string, "brightness" | "saturation" | "motion"> = {
  "signalstats.YAVG": "brightness",
  "signalstats.SATAVG": "saturation",
  "signalstats.YDIF": "motion",
};

/** ffmpeg's `metadata=mode=print` log as one record per frame; frames without the three stats are dropped. */
export function parseSignals(log: string): FrameSignal[] {
  const frames: Partial<FrameSignal>[] = [];
  for (const line of log.split("\n")) {
    const frame = FRAME.exec(line);
    if (frame) frames.push({ t: Number(frame[1]), cut: false });
    const stat = STAT.exec(line);
    const current = frames.at(-1);
    if (!stat || !current) continue;
    if (stat[1] === "scd.time") current.cut = true;
    else current[FIELDS[stat[1]!]!] = Number(stat[2]);
  }
  return frames.filter((f): f is FrameSignal => f.motion !== undefined && f.saturation !== undefined && f.brightness !== undefined);
}

export interface VideoFacts {
  shots: number;
  avgShot: number;
  longestShot: number;
  firstCut: number | null;
  /** Whether whisper heard speech; null when it was not checked. */
  speech: boolean | null;
}

const round1 = (x: number) => Math.round(x * 10) / 10;

export function videoFacts(cuts: number[], duration: number, speech: boolean | null): VideoFacts {
  const edges = [0, ...cuts, duration];
  const lengths = edges.slice(1).map((end, i) => end - edges[i]!);
  return { shots: lengths.length, avgShot: round1(duration / lengths.length), longestShot: round1(Math.max(...lengths)), firstCut: cuts[0] ?? null, speech };
}

const HOOK_SECONDS = 3;
/** The earliest start worth moving to the front. */
const MIN_START = 1;
/** Candidates closer than this would show Claude the same moment twice. */
const MIN_GAP = 2;

const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);

type Peak = { motion: number; saturation: number };

/** How promising `length` seconds from `start` look: colour and motion, each against the video's own peak. */
export function windowScore(signals: FrameSignal[], start: number, peak: Peak, length = HOOK_SECONDS): number {
  const frames = signals.filter((s) => s.t >= start && s.t < start + length);
  return mean(frames.map((f) => f.saturation)) / peak.saturation + mean(frames.map((f) => f.motion)) / peak.motion;
}

const peakOf = (signals: FrameSignal[]): Peak => ({
  motion: Math.max(1e-9, ...signals.map((s) => s.motion)),
  saturation: Math.max(1e-9, ...signals.map((s) => s.saturation)),
});

/** Whole-second starts from `first` to `last`, the most promising first. */
function rankedStarts(signals: FrameSignal[], first: number, last: number, length: number): number[] {
  const peak = peakOf(signals);
  return Array.from({ length: Math.floor(last) - first + 1 }, (_, i) => first + i)
    .map((t) => ({ t, score: windowScore(signals, t, peak, length) }))
    .sort((a, b) => b.score - a.score)
    .map((w) => w.t);
}

/** The first `max` of `times` that are at least `gap` from every one taken before, in time order. */
function spaced(times: number[], gap: number, max: number): number[] {
  const picked: number[] = [];
  for (const t of times) {
    if (picked.length < max && picked.every((p) => Math.abs(p - t) >= gap)) picked.push(t);
  }
  return picked.sort((a, b) => a - b);
}

/**
 * Moments that could open the reel: each shot's start, then the most colourful and moving windows,
 * at least two seconds apart, at most `max`, in time order.
 */
export function hookCandidates(signals: FrameSignal[], duration: number, max: number): number[] {
  const last = duration - HOOK_SECONDS;
  if (last < MIN_START) return [];
  const cuts = signals.filter((s) => s.cut && s.t >= MIN_START && s.t <= last).map((s) => round1(s.t));
  return spaced([...cuts, ...rankedStarts(signals, MIN_START, last, HOOK_SECONDS)], MIN_GAP, max);
}

/**
 * The parts of long footage worth keeping: up to `count` stretches of `length` seconds, the most colourful
 * and moving, none overlapping, in time order. A clip shorter than a stretch is offered whole.
 */
export function bestWindows(signals: FrameSignal[], duration: number, length: number, count: number): { start: number; end: number }[] {
  if (duration < length) return duration > 0 ? [{ start: 0, end: duration }] : [];
  return spaced(rankedStarts(signals, 0, duration - length, length), length, count).map((t) => ({ start: t, end: t + length }));
}
