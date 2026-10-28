import { describe, expect, it } from "vitest";
import type { Post, PostInsights as Insights, ViewSnapshot } from "../src/domain/types.ts";
import {
  analyze,
  groupLift,
  nicheBrief,
  normals,
  scorePosts,
  traitsOf,
  viewsAtAge,
} from "../src/domain/virality.ts";

const NOW = new Date("2026-10-27T12:00:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function post(id: string, daysAgo: number, caption = "", likes = 100, comments = 5, surface: Post["surface"] = "REELS"): Post {
  return {
    id,
    caption,
    kind: "VIDEO",
    surface,
    mediaUrl: null,
    thumbnailUrl: null,
    permalink: `https://instagram.com/reel/${id}`,
    postedAt: new Date(NOW.getTime() - daysAgo * DAY),
    likes,
    comments,
  };
}

describe("normals", () => {
  it("is the median of posts older than 48 hours, per surface and overall", () => {
    const posts = [post("new", 1), post("a", 3), post("b", 4), post("c", 5), post("f", 6, "", 100, 5, "FEED")];
    const insights: Record<string, Insights> = {
      new: { views: 1_000_000 },
      a: { views: 100 },
      b: { views: 300 },
      c: { views: 200 },
      f: { reach: 50 },
    };
    expect(normals(posts, insights, NOW)).toEqual({ ALL: 150, REELS: 200, FEED: 50 });
  });
});

describe("viewsAtAge", () => {
  it("interpolates between snapshots, starting from zero at posting time", () => {
    const postedAt = new Date(NOW.getTime() - 10 * HOUR);
    const snaps: ViewSnapshot[] = [
      { postId: "p", at: new Date(postedAt.getTime() + 2 * HOUR), views: 200 },
      { postId: "p", at: new Date(postedAt.getTime() + 6 * HOUR), views: 600 },
    ];
    expect(viewsAtAge(snaps, postedAt, 1)).toBe(100);
    expect(viewsAtAge(snaps, postedAt, 4)).toBe(400);
    expect(viewsAtAge(snaps, postedAt, 8)).toBeNull();
  });
});

describe("groupLift", () => {
  it("is ×1 with no posts and pulls a single lucky post toward ×1", () => {
    expect(groupLift([])).toBe(1);
    expect(groupLift([8])).toBe(2); // 2^(3 / (1 + 2))
    expect(groupLift([4, 4, 4, 4, 4, 4])).toBeCloseTo(2 ** (12 / 8));
  });
});

describe("scorePosts", () => {
  const posts = [post("hit", 3, "", 100, 5), post("a", 4), post("b", 5), post("c", 6), post("flop", 7, "", 100, 0)];
  const insights: Record<string, Insights> = {
    hit: { views: 8000, reach: 6000, shares: 30, saved: 120, skipRate: 0.25 },
    a: { views: 1000, reach: 800, shares: 2, saved: 8 },
    b: { views: 1000, reach: 800, shares: 2, saved: 8 },
    c: { views: 1000, reach: 800, shares: 2, saved: 8 },
    flop: { views: 200, reach: 180, shares: 0, saved: 0, skipRate: 0.8 },
  };
  const scored = new Map(scorePosts({ posts, insights, now: NOW }).map((s) => [s.post.id, s]));

  it("measures views against the account's normal and flags 5× as a breakout", () => {
    expect(scored.get("hit")!.multiple).toBe(8);
    expect(scored.get("hit")!.breakout).toBe(true);
    expect(scored.get("a")!.breakout).toBe(false);
  });
  it("ranks a post that beats normal on views, shares, saves and skip above a typical one, and a flop below", () => {
    const [hit, typical, flop] = ["hit", "a", "flop"].map((id) => scored.get(id)!);
    expect(hit!.score).toBeGreaterThan(75);
    expect(hit!.level).toBe("very_high");
    expect(typical!.score).toBeGreaterThanOrEqual(45);
    expect(typical!.score).toBeLessThanOrEqual(55);
    expect(flop!.score).toBeLessThan(35);
    expect(flop!.level).toBe("low");
  });
  it("explains the score through its drivers", () => {
    const signals = scored.get("hit")!.drivers.map((d) => d.signal);
    expect(signals).toEqual(["views", "shares", "saves", "comments", "skip"]);
    const points = Object.fromEntries(scored.get("hit")!.drivers.map((d) => [d.signal, d.points]));
    expect(points.views).toBeGreaterThan(0);
    expect(points.shares).toBeGreaterThan(0);
    expect(points.saves).toBeGreaterThan(0);
    expect(points.skip).toBeGreaterThan(0);
    expect(points.comments).toBe(0); // same comments per like as the account's normal
  });
  it("judges a young post by its pace against other posts at the same age", () => {
    const young = post("young", 0.25); // 6 hours old
    const old = ["a", "b", "c"].map((id, i) => post(id, 5 + i));
    const snapshots: ViewSnapshot[] = old.flatMap((p) => [
      { postId: p.id, at: new Date(p.postedAt.getTime() + 6 * HOUR), views: 300 },
      { postId: p.id, at: new Date(p.postedAt.getTime() + 48 * HOUR), views: 1000 },
    ]);
    snapshots.push(
      { postId: "young", at: new Date(NOW.getTime() - 2 * HOUR), views: 600 },
      { postId: "young", at: NOW, views: 1200 },
    );
    const ins: Record<string, Insights> = { young: { views: 1200 }, a: { views: 1000 }, b: { views: 1000 }, c: { views: 1000 } };
    const y = scorePosts({ posts: [young, ...old], insights: ins, snapshots, now: NOW }).find((s) => s.post.id === "young")!;
    expect(y.mature).toBe(false);
    expect(y.pace).toBe(4);
    expect(y.velocity).toBe(300);
    expect(y.drivers[0]!.signal).toBe("pace");
  });
  it("leaves pace empty with fewer than three comparable posts", () => {
    const y = scorePosts({ posts: [post("y", 0.1)], insights: { y: { views: 10 } }, now: NOW })[0]!;
    expect(y.pace).toBeNull();
    expect(y.multiple).toBeNull();
  });
});

describe("traitsOf", () => {
  it("names surface, caption length, hashtag count, weekday and opening", () => {
    const p = post("p", 0, "Сколько стоит Гальштат?\nОтвет в конце #austria #drone");
    p.postedAt = new Date("2026-10-25T10:00:00"); // Sunday
    expect(traitsOf(p)).toEqual(["surface:REELS", "caption:short", "hashtags:1-5", "day:weekend", "opening:question"]);
    expect(traitsOf(post("q", 0, ""))).toContain("caption:blank");
  });
});

describe("analyze", () => {
  // Drone reels fly; city walks do not. One fresh drone reel is hot.
  const posts = [
    post("d0", 1, "Дрон над Липари #drone"),
    post("d1", 5, "Дрон над озером #drone"),
    post("d2", 40, "Дрон в горах #drone"),
    post("d3", 90, "Дрон над морем #drone"),
    post("w1", 6, "Прогулка по городу"),
    post("w2", 9, "Прогулка по рынку"),
    post("w3", 12, "Прогулка вечером"),
    post("x1", 8, "Закат"),
    post("x2", 10, "Кофе"),
  ];
  const views: Record<string, number> = { d0: 9000, d1: 3000, d2: 2500, d3: 8000, w1: 400, w2: 500, w3: 450, x1: 1000, x2: 1000 };
  const insights = Object.fromEntries(Object.entries(views).map(([id, v]) => [id, { views: v, reach: v, shares: 1, saved: 5 }]));
  const report = analyze({ posts, insights, now: NOW });

  it("finds the account's winning and losing topics", () => {
    const drone = report.topics.find((t) => t.key === "drone")!;
    const walk = report.topics.find((t) => t.label.startsWith("прогулк"))!;
    expect(drone.lift).toBeGreaterThan(1.3);
    expect(walk.lift).toBeLessThan(0.8);
    expect(report.topics[0]!.lift).toBeGreaterThanOrEqual(report.topics.at(-1)!.lift);
  });
  it("reports posts of the last two weeks at 3× or more as a hot streak, biggest first, with a 48-hour follow-up", () => {
    // Normal = median of the 8 mature posts = 1000, so d0 is 9× and d1 is 3×.
    expect(report.hotStreak.map((h) => [h.post.id, h.multiple])).toEqual([
      ["d0", 9],
      ["d1", 3],
    ]);
    expect(report.hotStreak[0]!.followUpBy.getTime() - NOW.getTime()).toBe(48 * HOUR);
  });
  it("offers old breakouts a second life", () => {
    expect(report.secondLife.map((p) => p.post.id)).toEqual(["d3"]);
  });
  it("turns the findings into recommendations", () => {
    const text = report.recommendations.join("\n");
    expect(text).toContain("Горячая серия");
    expect(text).toContain("Темы, которые у вас работают");
    expect(text).toContain("Второй шанс");
    expect(text).toContain("Репостов мало");
  });
  it("seeds a niche research request with the account's own topics", () => {
    const brief = nicheBrief(report, "Дрон-видео из путешествий");
    expect(brief).toContain("#drone");
    expect(brief).toContain("О профиле: Дрон-видео из путешествий");
  });
});
