import { describe, expect, it } from "vitest";
import { bestWindows, hookCandidates, parseSignals, videoFacts, windowScore, type FrameSignal } from "../src/domain/signals.ts";

const LOG = `frame:0    pts:0       pts_time:0
lavfi.signalstats.YAVG=69.4
lavfi.signalstats.SATAVG=11.2
lavfi.signalstats.YDIF=0
lavfi.scd.mafd=0.000
lavfi.scd.score=0.000
frame:1    pts:512     pts_time:0.0333
lavfi.signalstats.YAVG=69.5
lavfi.signalstats.SATAVG=11.3
lavfi.signalstats.YDIF=0.12
lavfi.scd.score=0.1
frame:2    pts:1024    pts_time:4
lavfi.signalstats.YAVG=60.6
lavfi.signalstats.SATAVG=9.4
lavfi.signalstats.YDIF=11.9
lavfi.scd.score=11.7
lavfi.scd.time=4
`;

describe("parseSignals", () => {
  it("reads each frame's time, motion, colour, brightness and scene cut", () => {
    expect(parseSignals(LOG)).toEqual([
      { t: 0, motion: 0, saturation: 11.2, brightness: 69.4, cut: false },
      { t: 0.0333, motion: 0.12, saturation: 11.3, brightness: 69.5, cut: false },
      { t: 4, motion: 11.9, saturation: 9.4, brightness: 60.6, cut: true },
    ]);
  });
  it("skips lines before the first frame and frames without stats", () => {
    expect(parseSignals("lavfi.signalstats.YAVG=1\nframe:0 pts:0 pts_time:0\n")).toEqual([]);
  });
  it("drops a frame that lacks any one of the three stats", () => {
    const frame = (t: number, stats: string[]) => [`frame:${t} pts:${t} pts_time:${t}`, ...stats].join("\n");
    const [y, s, d] = ["lavfi.signalstats.YAVG=1", "lavfi.signalstats.SATAVG=2", "lavfi.signalstats.YDIF=3"];
    const log = [frame(0, [s, d]), frame(1, [y, d]), frame(2, [y, s]), frame(3, [y, s, d])].join("\n");
    expect(parseSignals(log).map((f) => f.t)).toEqual([3]);
  });
});

/** A 16-second reel like the one on the account: four 4-second shots, the third the most colourful. */
function reel(): FrameSignal[] {
  const out: FrameSignal[] = [];
  for (let i = 0; i < 64; i++) {
    const t = i / 4;
    const shot = Math.floor(t / 4);
    out.push({ t, motion: t % 4 === 0 && t > 0 ? 12 : 0.2 + shot * 0.1, saturation: [11, 9, 14, 12][shot]!, brightness: [70, 60, 65, 82][shot]!, cut: t % 4 === 0 && t > 0 });
  }
  return out;
}

describe("videoFacts", () => {
  it("counts the shots from the cuts", () => {
    expect(videoFacts([4, 8, 12], 16, true)).toEqual({ shots: 4, avgShot: 4, longestShot: 4, firstCut: 4, speech: true });
    expect(videoFacts([], 9.5, null)).toEqual({ shots: 1, avgShot: 9.5, longestShot: 9.5, firstCut: null, speech: null });
    expect(videoFacts([2, 7], 12, false)).toEqual({ shots: 3, avgShot: 4, longestShot: 5, firstCut: 2, speech: false });
  });
});

/** One frame a second; colour and motion differ on every frame, so any frame let in or left out shows. */
const steps = (n: number, at: (t: number) => Partial<FrameSignal> = () => ({})): FrameSignal[] =>
  Array.from({ length: n }, (_, t) => ({ t, motion: [3, 5, 7, 11, 13, 17, 19][t % 7]!, saturation: 2 ** (t % 7), brightness: 50, cut: false, ...at(t) }));

describe("windowScore", () => {
  it("is the mean colour and motion of the three seconds from the start, each against the peak", () => {
    // Seconds 2, 3 and 4: saturation 4, 8, 16 (mean 28/3), motion 7, 11, 13 (mean 31/3).
    expect(windowScore(steps(7), 2, { motion: 31, saturation: 28 })).toBeCloseTo(2 / 3, 10);
    expect(windowScore(steps(7), 50, { motion: 31, saturation: 28 })).toBe(0);
  });
  it("can measure a longer stretch", () => {
    // Seconds 2 to 5: saturation 4, 8, 16, 32 (mean 15), motion 7, 11, 13, 17 (mean 12).
    expect(windowScore(steps(7), 2, { motion: 12, saturation: 15 }, 4)).toBeCloseTo(2, 10);
  });
});

describe("hookCandidates", () => {
  const flat = (n: number, hot: (t: number) => boolean, cut: (t: number) => boolean = () => false): FrameSignal[] =>
    Array.from({ length: n }, (_, t) => ({ t, motion: hot(t) ? 10 : 1, saturation: hot(t) ? 10 : 1, brightness: 50, cut: cut(t) }));
  it("takes the best window, wherever it is, up to the last start that still fits", () => {
    expect(hookCandidates(flat(10, (t) => t >= 4 && t <= 6), 10, 1)).toEqual([4]);
    expect(hookCandidates(flat(10, (t) => t >= 7), 10, 1)).toEqual([7]);
  });
  it("counts cuts from the first second to the last start, and keeps candidates exactly two seconds apart", () => {
    expect(hookCandidates(flat(10, (t) => t === 4, (t) => t === 1 || t === 7), 10, 2)).toEqual([1, 7]);
    expect(hookCandidates(flat(10, () => false, (t) => t === 3 || t === 5), 10, 2)).toEqual([3, 5]);
  });
  it("still offers the one possible start of a reel just long enough", () => {
    expect(hookCandidates(flat(4, () => false), 4, 8)).toEqual([1]);
  });
  it("offers each shot's start and the most colourful, moving moments, a few seconds apart", () => {
    const c = hookCandidates(reel(), 16, 8);
    expect(c).toEqual(expect.arrayContaining([4, 8, 12]));
    expect(c.every((t) => t >= 1 && t <= 13)).toBe(true);
    expect(c.every((t, i) => i === 0 || t - c[i - 1]! >= 2)).toBe(true);
    expect(c).toEqual([...c].sort((a, b) => a - b));
  });
  it("keeps to the limit, cuts first", () => {
    expect(hookCandidates(reel(), 16, 2)).toEqual([4, 8]);
  });
  it("spreads over a single long shot when there are no cuts", () => {
    const still = Array.from({ length: 40 }, (_, i) => ({ t: i / 2, motion: 0.1, saturation: 10, brightness: 60, cut: false }));
    const c = hookCandidates(still, 20, 4);
    expect(c).toHaveLength(4);
    expect(c[0]).toBeGreaterThanOrEqual(1);
  });
  it("has nothing to offer in a reel too short to move its opening", () => {
    expect(hookCandidates(reel().slice(0, 12), 3, 8)).toEqual([]);
  });
});

describe("bestWindows", () => {
  const footage = (n: number, hot: (t: number) => boolean): FrameSignal[] =>
    Array.from({ length: n }, (_, t) => ({ t, motion: hot(t) ? 10 : 1, saturation: hot(t) ? 10 : 1, brightness: 50, cut: false }));
  it("offers the most colourful, moving stretches of the asked length, in time order, up to the count", () => {
    const clip = footage(16, (t) => (t >= 10 && t < 13) || (t >= 2 && t < 5));
    expect(bestWindows(clip, 16, 3, 2)).toEqual([{ start: 2, end: 5 }, { start: 10, end: 13 }]);
    expect(bestWindows(clip, 16, 3, 1)).toEqual([{ start: 2, end: 5 }]);
  });
  it("never overlaps two stretches, and lets them touch", () => {
    expect(bestWindows(footage(12, (t) => t >= 2 && t < 8), 12, 3, 2)).toEqual([{ start: 2, end: 5 }, { start: 5, end: 8 }]);
  });
  it("starts as early as the clip's first second, and no later than the last start that still fits", () => {
    expect(bestWindows(footage(10, (t) => t < 3), 10, 3, 1)).toEqual([{ start: 0, end: 3 }]);
    // Ever more colour and motion: the latest start would win if it were allowed past the end.
    const rising = Array.from({ length: 10 }, (_, t) => ({ t, motion: t + 1, saturation: t + 1, brightness: 50, cut: false }));
    expect(bestWindows(rising, 10, 3, 1)).toEqual([{ start: 7, end: 10 }]);
  });
  it("offers the whole of a clip shorter than a stretch, and nothing of an empty one", () => {
    expect(bestWindows(footage(2, () => true), 2, 3, 2)).toEqual([{ start: 0, end: 2 }]);
    expect(bestWindows(footage(1, () => true), 0.5, 3, 2)).toEqual([{ start: 0, end: 0.5 }]);
    expect(bestWindows([], 0, 3, 2)).toEqual([]);
  });
});
