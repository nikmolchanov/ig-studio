import { describe, expect, it } from "vitest";
import { z } from "zod";
import { frameTimes, hookPrompt, parseJsonAnswer, pickForReview, reelPrompt, summaryPrompt, type ReviewRow } from "../src/domain/reelsai.ts";

const NOW = new Date("2026-10-31T12:00:00Z");
const row = (id: string, views: number | null, daysAgo = 10, over: Partial<ReviewRow> = {}): ReviewRow => ({
  id,
  caption: `Reel ${id}\n\nmore`,
  permalink: `https://instagram.com/reel/${id}`,
  postedAt: new Date(NOW.getTime() - daysAgo * 86_400_000),
  views,
  reach: views === null ? null : Math.round(views * 0.8),
  skipRate: 0.7,
  avgWatchMs: 5000,
  trial: false,
  surface: "REELS",
  ...over,
});

describe("pickForReview", () => {
  it("takes the top, middle and bottom reels of the period by views", () => {
    const rows = [1, 9, 5, 3, 7, 2, 8, 4, 6, 10].map((v) => row(`r${v}`, v * 100));
    const picks = pickForReview(rows, NOW, 2);
    expect(picks.map((p) => [p.group, p.row.id])).toEqual([
      ["top", "r10"], ["top", "r9"],
      ["middle", "r6"], ["middle", "r5"],
      ["bottom", "r2"], ["bottom", "r1"],
    ]);
  });

  it("leaves out trial reels, feed posts, old reels and reels without views", () => {
    const rows = [row("a", 500), row("b", 400), row("c", 300), row("t", 900, 5, { trial: true }), row("f", 800, 5, { surface: "FEED" }), row("o", 700, 91), row("n", null)];
    expect(pickForReview(rows, NOW, 3).map((p) => [p.group, p.row.id])).toEqual([["top", "a"], ["middle", "b"], ["bottom", "c"]]);
  });

  it("counts a reel posted exactly 90 days ago", () => {
    expect(pickForReview([row("a", 3), row("b", 2), row("c", 1, 90)], NOW, 1).map((p) => p.row.id)).toEqual(["a", "b", "c"]);
  });

  it("needs at least three reels", () => {
    expect(pickForReview([row("a", 1), row("b", 2)], NOW, 3)).toEqual([]);
  });
});

describe("frameTimes", () => {
  it("looks closely at the first three seconds, then evenly to the end", () => {
    expect(frameTimes(20, 10)).toEqual([0, 0.5, 1, 1.5, 2, 3, 7.1, 11.3, 15.4, 19.5]);
  });
  it("adds even a single frame after the opening", () => {
    expect(frameTimes(20, 7)).toEqual([0, 0.5, 1, 1.5, 2, 3, 19.5]);
  });
  it("adds nothing after the opening when the video ends right after it", () => {
    expect(frameTimes(3.5, 8)).toEqual([0, 0.5, 1, 1.5, 2, 3]);
  });
  it("stays inside a short video", () => {
    expect(frameTimes(2, 10)).toEqual([0, 0.5, 1, 1.5]);
    expect(frameTimes(4, 6)).toEqual([0, 0.5, 1, 1.5, 2, 3]);
  });
});

describe("prompts", () => {
  const frames = [{ file: "f0.jpg", at: 0 }, { file: "f1.jpg", at: 0.5 }];
  it("asks about one reel with its numbers, caption and frames, for JSON in Russian", () => {
    const text = reelPrompt({ group: "bottom", row: row("x", 120), medianViews: 300, frames });
    for (const part of ["худших", "120 просмотров", "×0.4", "skip rate 70%", "5.0 с", "Reel x", "f0.jpg (0 с)", "f1.jpg (0.5 с)", '"hookScore"', "по-русски"]) expect(text).toContain(part);
    expect(reelPrompt({ group: "top", row: row("y", null, 1, { skipRate: null, avgWatchMs: null }), medianViews: null, frames })).toContain("лучших");
    expect(reelPrompt({ group: "top", row: row("y", null), medianViews: 300, frames })).not.toContain("×");
  });
  it("gives Claude the measured shots and speech, when measured", () => {
    const facts = { shots: 4, avgShot: 4, longestShot: 4.5, firstCut: 4, speech: false };
    expect(reelPrompt({ group: "top", row: row("x", 100), medianViews: 100, frames, facts })).toContain("Измерено: 4 плана, средний 4 с, самый длинный 4.5 с, первая склейка на 4 с; речи нет.");
    expect(reelPrompt({ group: "top", row: row("x", 100), medianViews: 100, frames, facts: { ...facts, shots: 1, firstCut: null, speech: null } })).toContain("Измерено: 1 план, средний 4 с, самый длинный 4.5 с, склеек нет; речь не проверялась.");
    expect(reelPrompt({ group: "top", row: row("x", 100), medianViews: 100, frames, facts: { ...facts, shots: 5, speech: true } })).toContain("5 планов");
    expect(reelPrompt({ group: "top", row: row("x", 100), medianViews: 100, frames, facts: { ...facts, speech: true } })).toContain("есть речь");
    expect(reelPrompt({ group: "top", row: row("x", 100), medianViews: 100, frames })).not.toContain("Измерено");
  });

  it("asks for the strongest three seconds", () => {
    const text = hookPrompt("Villa on the cliff", frames);
    expect(text).toContain('"start"');
    expect(text).toContain("f1.jpg (0.5 с)");
  });
  it("asks to compare the groups", () => {
    const text = summaryPrompt([{ group: "top", caption: "A", verdict: "сильный хук" }, { group: "bottom", caption: "B\nmore", verdict: "медленно" }]);
    for (const part of ["Лучшие:\n- A: сильный хук", "Средние:\n\n", "Худшие:\n- B: медленно", '"working"', '"next"']) expect(text).toContain(part);
  });
});

describe("parseJsonAnswer", () => {
  const schema = z.object({ a: z.number() });
  it("reads JSON even inside a fenced block or after words", () => {
    expect(parseJsonAnswer('```json\n{"a": 1}\n```', schema)).toEqual({ a: 1 });
    expect(parseJsonAnswer('Вот ответ: {"a": 2} готово', schema)).toEqual({ a: 2 });
  });
  it("says in words when the answer is not the JSON asked for", () => {
    expect(() => parseJsonAnswer("нет", schema)).toThrow("не в том формате");
    expect(() => parseJsonAnswer('{"a": "x"}', schema)).toThrow("не в том формате");
    expect(() => parseJsonAnswer("{a: 1}", schema)).toThrow("не в том формате");
  });
});
