import { describe, expect, it } from "vitest";
import { postRow } from "../src/domain/analytics.ts";
import { comparisons, growthCurve, rank } from "../src/domain/postreport.ts";
import type { Post, PostInsights } from "../src/domain/types.ts";

const posted = new Date("2026-10-20T10:00:00Z");
const post = (id: string, surface: Post["surface"] = "REELS", likes = 10): Post => ({
  id, caption: id, kind: surface === "REELS" ? "VIDEO" : "IMAGE", surface, mediaUrl: null, thumbnailUrl: null, permalink: `https://instagram.com/p/${id}`, postedAt: posted, likes, comments: 1,
});
const row = (id: string, insights: PostInsights, surface: Post["surface"] = "REELS", likes = 10) => postRow(post(id, surface, likes), insights);

const rows = [
  row("me", { views: 3000, reach: 2000, skipRate: 0.3, avgWatchMs: 6000, shares: 6, saved: 4 }),
  row("a", { views: 1000, reach: 800, skipRate: 0.6, avgWatchMs: 3000 }),
  row("b", { views: 500, reach: 400, skipRate: 0.5 }),
  row("c", { views: 1500, reach: 1000 }),
  row("photo", { reach: 5000, follows: 3, profileVisits: 9 }, "FEED", 40),
  row("photo2", { reach: 1000, follows: 1 }, "FEED", 20),
];

describe("comparisons", () => {
  it("sets a reel's numbers against the median of the other reels", () => {
    const c = Object.fromEntries(comparisons(rows[0]!, rows).map((x) => [x.key, x]));
    expect(c.views).toEqual({ key: "views", label: "Просмотры", format: "num", value: 3000, norm: 1000, ratio: 3 });
    expect(c.skipRate).toMatchObject({ value: 0.3, norm: 0.55, format: "pct" });
    expect(c.skipRate!.ratio).toBeCloseTo(0.3 / 0.55);
    expect(c.avgWatchMs).toMatchObject({ norm: 3000, ratio: 2, format: "ms" });
    // Shares: the others have none, so there is no norm.
    expect(c.shares).toMatchObject({ value: 6, norm: null, ratio: null });
    expect(Object.keys(c)).toEqual(["views", "reach", "likes", "comments", "saves", "shares", "er", "skipRate", "avgWatchMs", "rewatch"]);
  });
  it("takes a feed post's own numbers, follows and visits among them", () => {
    const c = comparisons(rows[4]!, rows);
    expect(c.map((x) => x.key)).toEqual(["reach", "likes", "comments", "saves", "shares", "er", "follows", "profileVisits"]);
    expect(c[0]).toMatchObject({ value: 5000, norm: 1000, ratio: 5 });
    expect(c[7]).toMatchObject({ value: 9, norm: null, ratio: null });
  });
  it("has no ratio against a zero norm", () => {
    const zeros = [row("x", { views: 10 }), row("y", { views: 0 })];
    expect(comparisons(zeros[0]!, zeros)[0]).toMatchObject({ norm: 0, ratio: null });
  });
});

describe("rank", () => {
  it("places a reel by views among reels, a feed post by reach among feed posts", () => {
    expect(rank(rows[0]!, rows)).toEqual({ place: 1, of: 4 });
    expect(rank(rows[2]!, rows)).toEqual({ place: 4, of: 4 });
    expect(rank(rows[5]!, rows)).toEqual({ place: 2, of: 2 });
    expect(rank(row("blind", {}), rows)).toBeNull();
    // Posts without views do not count as ahead of one with none yet.
    const zero = [row("z", { views: 0 }), row("n1", {}), row("n2", {})];
    expect(rank(zero[0]!, zero)).toEqual({ place: 1, of: 3 });
  });
});

describe("growthCurve", () => {
  const h = (n: number) => new Date(posted.getTime() + n * 3_600_000);
  it("reads the post's views at each age and the other posts' median at the same age", () => {
    const snapshots = [
      { postId: "me", at: h(6), views: 600 },
      { postId: "me", at: h(24), views: 2400 },
      { postId: "a", at: h(12), views: 120 },
      { postId: "b", at: h(12), views: 360 },
      { postId: "photo", at: h(12), views: 9999 },
    ];
    const curve = growthCurve(rows[0]!, rows, snapshots);
    expect(curve.map((p) => p.hours)).toEqual([1, 3, 6, 12, 24, 48, 72, 168]);
    expect(curve[0]).toEqual({ hours: 1, views: 100, norm: 20 });
    expect(curve[3]).toEqual({ hours: 12, views: 1200, norm: 240 });
    expect(curve[4]).toEqual({ hours: 24, views: 2400, norm: null });
    expect(curve[5]).toEqual({ hours: 48, views: null, norm: null });
  });
  it("has nothing for a post the app never recorded", () => {
    expect(growthCurve(rows[3]!, rows, [{ postId: "a", at: h(12), views: 120 }])[3]).toEqual({ hours: 12, views: null, norm: 120 });
  });
});
