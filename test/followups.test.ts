import { describe, expect, it } from "vitest";
import type { Known } from "../src/domain/checks.ts";
import { freeDay, hitsToFollow } from "../src/domain/followups.ts";
import type { RankedPost } from "../src/domain/metrics.ts";

const now = new Date("2026-11-01T12:00:00Z");
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);
const row = (id: string, multiple: number | null, postedAt: Date, over: Partial<RankedPost["post"]> = {}): RankedPost => ({
  post: { id, caption: `${id} caption`, kind: "VIDEO", surface: "REELS", mediaUrl: null, thumbnailUrl: null, permalink: `https://instagram.com/reel/${id}`, postedAt, likes: 1, comments: 0, ...over },
  insights: { views: 700 },
  score: 700,
  multiple,
  engagement: null,
});
const reelOn = (iso: string, queued = false): Known => ({ caption: "x", at: new Date(iso), reel: true, queued, multiple: null });

describe("freeDay", () => {
  it("is the first day from today on with no reel, up to the deadline's day", () => {
    expect(freeDay(now, new Date("2026-11-03T10:00:00Z"), [reelOn("2026-11-01T08:00:00Z")])).toEqual(new Date(2026, 10, 2));
    expect(freeDay(now, new Date("2026-11-03T10:00:00Z"), [])).toEqual(new Date(2026, 10, 1));
    expect(freeDay(now, new Date("2026-11-03T10:00:00Z"), [reelOn("2026-11-01T08:00:00Z"), reelOn("2026-11-02T18:00:00Z", true)])).toEqual(new Date(2026, 10, 3));
    // A deadline at midnight still leaves that day.
    expect(freeDay(now, new Date(2026, 10, 2), [reelOn("2026-11-01T08:00:00Z")])).toEqual(new Date(2026, 10, 2));
    // A photo does not take the day.
    expect(freeDay(now, new Date("2026-11-01T20:00:00Z"), [{ ...reelOn("2026-11-01T08:00:00Z"), reel: false }])).toEqual(new Date(2026, 10, 1));
  });
  it("is null when every day up to the deadline has a reel", () => {
    expect(freeDay(now, new Date("2026-11-02T10:00:00Z"), [reelOn("2026-11-01T08:00:00Z"), reelOn("2026-11-02T18:00:00Z")])).toBeNull();
    expect(freeDay(now, hoursAgo(1), [])).toBeNull();
    expect(freeDay(now, now, [])).toBeNull();
  });
});

describe("hitsToFollow", () => {
  it("finds reels of the last two days at three times the norm or more, with their deadline", () => {
    const rows = [row("hit", 4.9, hoursAgo(20)), row("small", 2.9, hoursAgo(10)), row("old", 9, hoursAgo(49)), row("edge", 3, hoursAgo(48)), row("none", null, hoursAgo(2))];
    const hits = hitsToFollow(rows, now, [reelOn("2026-10-31T16:00:00Z")]);
    expect(hits.map((h) => h.post.id)).toEqual(["hit", "edge"]);
    expect(hits[0]).toMatchObject({ multiple: 4.9, views: 700, deadline: new Date("2026-11-02T16:00:00Z"), hoursLeft: 28, freeDay: new Date(2026, 10, 1), safari: false, trial: false });
    expect(hits[1]).toMatchObject({ hoursLeft: 0, freeDay: null });
  });
  it("puts the strongest hit first", () => {
    expect(hitsToFollow([row("edge", 3, hoursAgo(5)), row("hit", 4.9, hoursAgo(6))], now, []).map((h) => h.post.id)).toEqual(["hit", "edge"]);
  });

  it("marks safari, which stays outside the series, and a trial reel", () => {
    const [h] = hitsToFollow([row("lions", 5, hoursAgo(5), { caption: "A whole lion pride", sharedToFeed: false })], now, []);
    expect(h).toMatchObject({ safari: true, trial: true });
  });
});
