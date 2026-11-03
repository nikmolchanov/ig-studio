import { describe, expect, it } from "vitest";
import { bestStart, clock, loudness, onBeat, rhythmNote, type Rhythm } from "../src/domain/rhythm.ts";

/** A track measured every half second, its loudness given second by second. */
function track(duration: number, beats: number[], level: (t: number) => number): Rhythm {
  return { duration, tempo: 120, beats, energy: Array.from({ length: duration * 2 }, (_, i) => level(i / 2)), step: 0.5 };
}

const every = (from: number, to: number, gap: number) => Array.from({ length: Math.round((to - from) / gap) + 1 }, (_, i) => from + i * gap);

describe("loudness", () => {
  const r = track(4, [], (t) => t);
  it("is the mean loudness of the moments from the start up to, not including, the end", () => {
    // Moments at 1, 1.5, 2 and 2.5 s.
    expect(loudness(r, 1, 3)).toBe(1.75);
    expect(loudness(r, 0.9, 1.6)).toBe(1.25);
  });
  it("counts only the moments inside the track, and none as zero", () => {
    expect(loudness(r, -2, 1)).toBe(0.25);
    expect(loudness(r, 4, 6)).toBe(0);
    expect(loudness(r, 3.5, 6)).toBe(3.5);
    expect(loudness(track(4, [], (t) => t + 1), -3, -1)).toBe(0);
  });
});

describe("onBeat", () => {
  it("counts the moments that land within 0.07 s of a beat", () => {
    expect(onBeat([1, 2, 3], [1.07, 2.5, 2.93, 3.08])).toBe(2);
    expect(onBeat([], [1])).toBe(0);
  });
});

describe("bestStart", () => {
  it("opens on the drop: where the track turns loud, over a part that was loud all along", () => {
    const r = track(20, every(0.5, 19.5, 0.5), (t) => (t < 6 || t >= 10 ? 1 : 0.2));
    expect(bestStart(r, 4, [])).toEqual({ at: 10, onBeat: 0, cuts: 0 });
  });

  it("weighs the whole reel's length, not only how it opens", () => {
    // Both open on the same rise; only the later one stays loud for all four seconds.
    const r = track(20, [4, 12], (t) => ((t >= 4 && t < 6) || (t >= 12 && t < 16) ? 1 : 0.5));
    expect(bestStart(r, 4, []).at).toBe(12);
  });

  it("starts the track where the reel's cuts fall on beats", () => {
    const r = track(12, [1, 2, 3, 4.5, 5, 6, 7], () => 0.5);
    // A cut 1.5 s in lands on a beat only from 3 (at 4.5) and from 4.5 (at 6): the earlier wins.
    expect(bestStart(r, 3, [1.5])).toEqual({ at: 3, onBeat: 1, cuts: 1 });
  });

  it("takes cuts on beats over a slightly louder part", () => {
    const r = track(16, [1, 2, 3, 4, 8.5, 10, 11.5, 13], (t) => (t < 8 ? 0.5 : 0.7));
    expect(bestStart(r, 3, [1, 2])).toEqual({ at: 1, onBeat: 2, cuts: 2 });
  });

  it("weighs cuts on beats as a share of the reel's cuts, so one missed cut does not outweigh a much louder part", () => {
    // From 1, all four cuts land on beats over a quiet part; from 10, three of four over a loud one.
    const r = track(20, [1, 2, 3, 4, 4.5, 10, 11, 12, 13], (t) => (t < 9 ? 0.5 : 0.9));
    expect(bestStart(r, 4, [1, 2, 3, 3.5])).toEqual({ at: 10, onBeat: 3, cuts: 4 });
  });

  it("only starts where the whole reel fits, and from the start when it never does", () => {
    const r = track(10, [2, 5, 7, 8], (t) => (t >= 8 ? 1 : 0.3));
    expect(bestStart(r, 3, []).at).toBe(7);
    expect(bestStart(r, 12, [])).toEqual({ at: 0, onBeat: 0, cuts: 0 });
  });
});

describe("clock", () => {
  it("reads seconds as minutes and seconds, the way Instagram's music picker shows them", () => {
    expect([0, 42.7, 65, 600].map(clock)).toEqual(["0:00", "0:42", "1:05", "10:00"]);
  });
});

describe("rhythmNote", () => {
  it("says where the track starts, its tempo and how many cuts land on a beat", () => {
    expect(rhythmNote("sos.mp3", { tempo: 112.3, start: { at: 42.7, onBeat: 5, cuts: 6 } })).toBe("Звук: sos.mp3 с 0:42, 112 BPM, в долю 5 из 6 склеек");
    expect(rhythmNote("sos.mp3", { tempo: 120, start: { at: 0, onBeat: 1, cuts: 1 } })).toBe("Звук: sos.mp3 с 0:00, 120 BPM, в долю 1 из 1 склейки");
    expect(rhythmNote("sos.mp3", { tempo: 120, start: { at: 3, onBeat: 0, cuts: 0 } })).toBe("Звук: sos.mp3 с 0:03, 120 BPM");
  });
  it("says why the track starts from the beginning when the rhythm was not measured", () => {
    expect(rhythmNote("sos.mp3", null)).toBe("Звук: sos.mp3 с начала — ритм не измерен (librosa не установлена)");
  });
});
