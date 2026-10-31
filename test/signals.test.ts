import { describe, expect, it } from "vitest";
import { hookCandidates, parseSignals, videoFacts, type FrameSignal } from "../src/domain/signals.ts";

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

describe("hookCandidates", () => {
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
