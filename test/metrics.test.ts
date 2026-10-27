import { describe, expect, it } from "vitest";
import {
  bestTimes,
  engagementRate,
  growth,
  median,
  rankPosts,
} from "../src/domain/metrics.ts";
import type { Post, PostInsights } from "../src/domain/types.ts";

function post(id: string, postedAt: string, likes = 10, comments = 2): Post {
  return {
    id,
    caption: "",
    kind: "VIDEO",
    surface: "REELS",
    mediaUrl: null,
    thumbnailUrl: null,
    permalink: `https://instagram.com/p/${id}`,
    postedAt: new Date(postedAt),
    likes,
    comments,
  };
}

describe("median", () => {
  it("is the middle value of an odd list and the mean of the middle pair of an even one", () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
  it("is null for an empty list", () => {
    expect(median([])).toBeNull();
  });
});

describe("engagementRate", () => {
  it("is likes + comments + saves + shares over reach", () => {
    const p = post("a", "2026-10-01T10:00:00Z", 30, 10);
    expect(engagementRate(p, { reach: 200, saved: 5, shares: 5 })).toBeCloseTo(0.25);
  });
  it("is null when reach is unknown or zero", () => {
    const p = post("a", "2026-10-01T10:00:00Z");
    expect(engagementRate(p, {})).toBeNull();
    expect(engagementRate(p, { reach: 0 })).toBeNull();
  });
});

describe("rankPosts", () => {
  it("ranks by outlier multiple of views over the account median, best first", () => {
    const posts = [post("a", "2026-10-01T10:00:00Z"), post("b", "2026-10-02T10:00:00Z"), post("c", "2026-10-03T10:00:00Z")];
    const insights: Record<string, PostInsights> = {
      a: { views: 1000, reach: 800 },
      b: { views: 4000, reach: 3000 },
      c: { views: 2000, reach: 1500 },
    };
    const ranked = rankPosts(posts, insights);
    expect(ranked.map((r) => r.post.id)).toEqual(["b", "c", "a"]);
    expect(ranked[0]!.multiple).toBe(2);
    expect(ranked[2]!.multiple).toBe(0.5);
    expect(ranked[0]!.engagement).toBeCloseTo(12 / 3000);
  });
  it("falls back to reach, then likes, when views are missing", () => {
    const posts = [post("a", "2026-10-01T10:00:00Z", 10), post("b", "2026-10-02T10:00:00Z", 30)];
    const ranked = rankPosts(posts, {});
    expect(ranked.map((r) => [r.post.id, r.multiple])).toEqual([
      ["b", 1.5],
      ["a", 0.5],
    ]);
  });
});

describe("bestTimes", () => {
  it("scores weekday x hour slots by the median engagement of posts in them", () => {
    // 2026-10-05 is a Monday.
    const posts = [
      post("c", "2026-10-06T18:00:00"),
      post("a", "2026-10-05T09:15:00"),
      post("b", "2026-10-12T09:40:00"),
    ];
    const insights: Record<string, PostInsights> = {
      a: { reach: 100, saved: 8 }, // (10+2+8)/100 = 0.2
      b: { reach: 100, saved: 18 }, // 0.3
      c: { reach: 100 }, // 0.12
    };
    const slots = bestTimes(posts, insights);
    expect(slots[0]).toEqual({ weekday: 1, hour: 9, posts: 2, score: 0.25 });
    expect(slots[1]).toEqual({ weekday: 2, hour: 18, posts: 1, score: 0.12 });
  });
  it("skips posts without reach", () => {
    expect(bestTimes([post("a", "2026-10-05T09:15:00")], {})).toEqual([]);
  });
});

describe("growth", () => {
  it("turns daily follower counts into day-over-day change", () => {
    expect(
      growth([
        { date: "2026-10-01", value: 100 },
        { date: "2026-10-03", value: 107 },
        { date: "2026-10-02", value: 103 },
      ]),
    ).toEqual([
      { date: "2026-10-02", value: 3 },
      { date: "2026-10-03", value: 4 },
    ]);
  });
});
