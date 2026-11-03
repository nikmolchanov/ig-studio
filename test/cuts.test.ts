import { describe, expect, it } from "vitest";
import { concatArgs, concatList, cutArgs, freeName, instagramMisfit, keyframeAtOrBefore, keyInterval, parseKeyframes, planCuts, projectFile } from "../src/domain/cuts.ts";

const KEYS = [0, 1.001, 2.002, 3.003, 4.004, 5.005];

describe("parseKeyframes", () => {
  it("keeps the times of keyframe packets, in order, once each", () => {
    expect(parseKeyframes("2.002000,K__\n0.033367,___\n0.000000,K__\nN/A,K__\n\n1.001000,K_D\n2.002000,K__\n")).toEqual([0, 1.001, 2.002]);
  });
});

describe("keyframeAtOrBefore", () => {
  it("is the last keyframe at or before the time, or the start", () => {
    expect(keyframeAtOrBefore(KEYS, 2.5)).toBe(2.002);
    expect(keyframeAtOrBefore(KEYS, 3.003)).toBe(3.003);
    expect(keyframeAtOrBefore([1, 2], 0.5)).toBe(0);
  });
});

describe("keyInterval", () => {
  it("is the usual gap between keyframes, or null with fewer than two", () => {
    expect(keyInterval([0, 1, 2, 2.5, 3.5])).toBe(1);
    expect(keyInterval([0])).toBeNull();
  });
});

describe("planCuts", () => {
  it("starts each piece on the keyframe at or before the asked start and ends it where asked", () => {
    expect(planCuts([{ start: 2.5, end: 4.2 }, { start: 0.4, end: 1.5 }], KEYS, 6)).toEqual([
      { start: 2.002, end: 4.2, asked: 2.5 },
      { start: 0, end: 1.5, asked: 0.4 },
    ]);
  });

  it("ends a piece at the end of the video when asked a little past it", () => {
    expect(planCuts([{ start: 5.1, end: 6.04 }], KEYS, 6)).toEqual([{ start: 5.005, end: 6, asked: 5.1 }]);
    // Up to and including 0.05 s past it.
    expect(planCuts([{ start: 5.1, end: 6.05 }], KEYS, 6)[0]!.end).toBe(6);
  });

  it("refuses, in words, pieces it cannot cut", () => {
    expect(() => planCuts([], KEYS, 6)).toThrow("Отметьте хотя бы один кусок");
    expect(() => planCuts(Array.from({ length: 21 }, () => ({ start: 0, end: 1 })), KEYS, 6)).toThrow("Не больше 20 кусков");
    expect(() => planCuts([{ start: 0, end: 1 }, { start: 3, end: 3.4 }], KEYS, 6)).toThrow("Кусок 2 короче 0,5 с");
    expect(() => planCuts([{ start: -1, end: 1 }], KEYS, 6)).toThrow("Кусок 1 выходит за видео");
    expect(() => planCuts([{ start: 5, end: 6.1 }], KEYS, 6)).toThrow("Кусок 1 выходит за видео");
    // Exactly half a second is enough.
    expect(planCuts(Array.from({ length: 20 }, () => ({ start: 1, end: 1.5 })), KEYS, 6)).toHaveLength(20);
  });
});

describe("cutArgs", () => {
  it("copies the picture and any sound from the keyframe, without re-encoding", () => {
    expect(cutArgs("in.MP4", { start: 2.002, end: 4.2, asked: 2.5 }, "out.mp4")).toEqual([
      "-y", "-ss", "2.002", "-i", "in.MP4", "-t", "2.198", "-map", "0:v:0", "-map", "0:a?", "-c", "copy", "-avoid_negative_ts", "make_zero", "-movflags", "+faststart", "out.mp4",
    ]);
  });
});

describe("concatList and concatArgs", () => {
  it("glues the pieces with ffmpeg's concat list, quotes and all, still without re-encoding", () => {
    expect(concatList(["/a/one.mp4", "/a/it's.mp4"])).toBe("file '/a/one.mp4'\nfile '/a/it'\\''s.mp4'\n");
    expect(concatArgs("list.txt", "out.mp4")).toEqual(["-y", "-f", "concat", "-safe", "0", "-i", "list.txt", "-map", "0", "-c", "copy", "-movflags", "+faststart", "out.mp4"]);
  });
});

describe("projectFile", () => {
  it("is a LosslessCut project with the pieces as named segments", () => {
    expect(JSON.parse(projectFile("DJI_0058.MP4", [{ start: 2.5, end: 4 }, { start: 10, end: 15.5 }]))).toEqual({
      version: 2,
      mediaFileName: "DJI_0058.MP4",
      cutSegments: [
        { start: 2.5, end: 4, name: "Кусок 1" },
        { start: 10, end: 15.5, name: "Кусок 2" },
      ],
    });
  });
});

describe("instagramMisfit", () => {
  it("says what Instagram's publishing API will not take: over 1920 px wide or 25 Mbit/s", () => {
    // DJI 4K: 3840 px, 3.49 GB over 300 s is 93 Mbit/s.
    expect(instagramMisfit(3840, 3_491_221_701, 300.27)).toBe("Для публикации через Instagram это слишком: 3840 px в ширину (можно до 1920), 93 Мбит/с (можно до 25)");
    expect(instagramMisfit(2160, 31_250_000, 10)).toBe("Для публикации через Instagram это слишком: 2160 px в ширину (можно до 1920)");
    expect(instagramMisfit(1080, 31_250_001, 10)).toBe("Для публикации через Instagram это слишком: 25 Мбит/с (можно до 25)");
    expect(instagramMisfit(1920, 31_250_000, 10)).toBeNull();
  });
});

describe("freeName", () => {
  it("keeps a free name and numbers a taken one", () => {
    expect(freeName("cut-a-1.mp4", new Set())).toBe("cut-a-1.mp4");
    expect(freeName("cut-a-1.mp4", new Set(["cut-a-1.mp4", "cut-a-1-2.mp4"]))).toBe("cut-a-1-3.mp4");
  });
});
