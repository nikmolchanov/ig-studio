import { describe, expect, it } from "vitest";
import {
  AGE_BANDS,
  followerSeries,
  only,
  formatStats,
  netSeries,
  postRow,
  postRows,
  postsInRange,
  reachByType,
  reachSplit,
  reelSummary,
  shareRows,
  shares,
  staticSummary,
  takeaways,
  topBy,
  topKeys,
  velocity,
  type AudienceSplit,
} from "../src/domain/analytics.ts";
import type { Post } from "../src/domain/types.ts";

const NOW = new Date("2026-10-31T12:00:00Z");

const post = (id: string, daysAgo: number, over: Partial<Post> = {}): Post => ({
  id,
  caption: `Post ${id}`,
  kind: "VIDEO",
  surface: "REELS",
  mediaUrl: null,
  thumbnailUrl: null,
  permalink: `https://instagram.com/p/${id}`,
  postedAt: new Date(NOW.getTime() - daysAgo * 86_400_000),
  likes: 10,
  comments: 2,
  ...over,
});

describe("postsInRange", () => {
  const posts = [post("new", 1), post("edge", 7), post("old", 7.01), post("trial", 2, { sharedToFeed: false }), post("shared", 3, { sharedToFeed: true })];
  it("keeps the posts of the last N days, trial reels included", () => {
    expect(postsInRange(posts, NOW, 7, true).map((p) => p.id)).toEqual(["new", "edge", "trial", "shared"]);
  });
  it("leaves trial reels out when asked", () => {
    expect(postsInRange(posts, NOW, 7, false).map((p) => p.id)).toEqual(["new", "edge", "shared"]);
  });
});

describe("postRow", () => {
  it("turns insights into the rates the tabs sort by", () => {
    const row = postRow(post("a", 1, { likes: 40, comments: 10 }), {
      reach: 1000,
      views: 1500,
      saved: 20,
      shares: 30,
      skipRate: 0.7,
      avgWatchMs: 4000,
      totalWatchMs: 6_000_000,
      follows: 5,
      profileVisits: 25,
    });
    expect(row).toMatchObject({
      id: "a",
      caption: "Post a",
      permalink: "https://instagram.com/p/a",
      kind: "VIDEO",
      surface: "REELS",
      reach: 1000,
      views: 1500,
      likes: 40,
      comments: 10,
      saves: 20,
      shares: 30,
      er: 0.1,
      shareRate: 0.03,
      saveRate: 0.02,
      rewatch: 1.5,
      skipRate: 0.7,
      avgWatchMs: 4000,
      totalWatchMs: 6_000_000,
      follows: 5,
      profileVisits: 25,
      followRate: 0.005,
      visitRate: 0.025,
    });
    expect(row.postedAt).toEqual(post("a", 1).postedAt);
    expect(row.trial).toBe(false);
    expect(postRow(post("t", 1, { sharedToFeed: false }), {}).trial).toBe(true);
    expect(postRow(post("f", 1, { surface: "FEED", kind: "IMAGE" }), {}).trial).toBe(false);
  });

  it("leaves a rate empty when its parts are missing or reach is zero", () => {
    const row = postRow(post("b", 1), { reach: 0, saved: 3 });
    expect(row).toMatchObject({ reach: 0, views: null, saves: 3, shares: null, er: null, shareRate: null, saveRate: null, rewatch: null });
    expect(postRow(post("c", 1), {})).toMatchObject({ reach: null, skipRate: null, avgWatchMs: null, totalWatchMs: null, follows: null, profileVisits: null, followRate: null, visitRate: null });
  });

  it("reads missing insights of a post as none", () => {
    expect(postRows([post("x", 1)], {})[0]).toMatchObject({ id: "x", reach: null });
  });
});

describe("topBy", () => {
  const rows = postRows([post("a", 1), post("b", 1), post("c", 1), post("d", 1)], {
    a: { reach: 100, shares: 1 },
    b: { reach: 100, shares: 9 },
    c: { reach: 100, shares: 4 },
    d: {},
  });
  it("takes the highest values first and skips rows without the value", () => {
    expect(topBy(rows, "shareRate", 2).map((r) => r.id)).toEqual(["b", "c"]);
    expect(topBy(rows, "shareRate", 10).map((r) => r.id)).toEqual(["b", "c", "a"]);
  });
  it("takes the lowest first when asked", () => {
    expect(topBy(rows, "shareRate", 2, true).map((r) => r.id)).toEqual(["a", "c"]);
  });
  it("keeps the input order of equal values", () => {
    const tied = postRows([post("x", 1), post("y", 1), post("z", 1)], { x: { reach: 10, shares: 1 }, y: { reach: 10, shares: 1 }, z: { reach: 10, shares: 1 } });
    expect(topBy(tied, "shareRate", 3).map((r) => r.id)).toEqual(["x", "y", "z"]);
    expect(topBy(tied, "shareRate", 3, true).map((r) => r.id)).toEqual(["x", "y", "z"]);
  });
});

describe("reelSummary", () => {
  it("averages watch time and skip rate, pools rewatch and sums watch time", () => {
    const reels = postRows([post("a", 1), post("b", 1), post("c", 1)], {
      a: { reach: 100, views: 300, avgWatchMs: 2000, totalWatchMs: 600_000, skipRate: 0.8 },
      b: { reach: 300, views: 300, avgWatchMs: 6000, totalWatchMs: 1_800_000, skipRate: 0.6 },
      c: { views: 999 },
    });
    expect(reelSummary(reels)).toEqual({
      count: 3,
      avgWatchMs: 4000,
      bestAvgWatchMs: 6000,
      rewatch: 1.5,
      totalWatchMs: 2_400_000,
      topWatchMs: 1_800_000,
      skipRate: 0.7,
    });
  });
  it("has no numbers without reels", () => {
    expect(reelSummary([])).toEqual({ count: 0, avgWatchMs: null, bestAvgWatchMs: null, rewatch: null, totalWatchMs: null, topWatchMs: null, skipRate: null });
  });
});

describe("staticSummary and formatStats", () => {
  const rows = postRows(
    [post("c1", 1, { kind: "CAROUSEL_ALBUM", surface: "FEED", likes: 50, comments: 0 }), post("c2", 2, { kind: "CAROUSEL_ALBUM", surface: "FEED", likes: 10, comments: 0 }), post("i", 3, { kind: "IMAGE", surface: "FEED", likes: 5, comments: 0 })],
    { c1: { reach: 100, saved: 2, follows: 1, profileVisits: 4 }, c2: { reach: 300, saved: 0, follows: 3, profileVisits: 0 }, i: {} },
  );
  it("pools follows and profile visits over reach and averages engagement", () => {
    expect(staticSummary(rows)).toEqual({ count: 3, er: (0.52 + 10 / 300) / 2, followRate: 4 / 400, visitRate: 4 / 400, follows: 4 });
  });
  it("compares carousels with images", () => {
    expect(formatStats(rows, ["CAROUSEL_ALBUM", "IMAGE"])).toEqual([
      { kind: "CAROUSEL_ALBUM", posts: 2, er: (0.52 + 10 / 300) / 2, saveRate: 0.01 },
      { kind: "IMAGE", posts: 1, er: null, saveRate: null },
    ]);
  });
  it("has no rates without data", () => {
    expect(staticSummary([])).toEqual({ count: 0, er: null, followRate: null, visitRate: null, follows: null });
  });
});

describe("follower growth", () => {
  const days = [
    { date: "2026-10-03", follows: 5, unfollows: 1 },
    { date: "2026-10-01", follows: 2, unfollows: 4 },
    { date: "2026-10-02", follows: 0, unfollows: 0 },
  ];
  it("nets follows against unfollows, oldest day first", () => {
    expect(netSeries(days)).toEqual([
      { date: "2026-10-01", value: -2 },
      { date: "2026-10-02", value: 0 },
      { date: "2026-10-03", value: 4 },
    ]);
  });
  it("counts only follows on a day without unfollows", () => {
    expect(netSeries([{ date: "2026-10-01", follows: 3, unfollows: null }])).toEqual([{ date: "2026-10-01", value: 3 }]);
  });
  it("walks the follower count back from today through the net changes", () => {
    expect(followerSeries(100, netSeries(days))).toEqual([
      { date: "2026-10-01", value: 96 },
      { date: "2026-10-02", value: 96 },
      { date: "2026-10-03", value: 100 },
    ]);
  });

  const net = (values: number[]) => values.map((value, i) => ({ date: `2026-10-${String(i + 1).padStart(2, "0")}`, value }));
  it("compares this week's net growth with the average earlier week", () => {
    // Earlier full weeks: -14 and -7; the partial day before them is left out.
    const series = net([50, ...Array(7).fill(-2), ...Array(7).fill(-1), ...Array(7).fill(1)]);
    expect(velocity(series, 1000)).toEqual({ thisWeek: 0.007, priorWeeks: -0.0105, accelerating: true });
  });
  it("says slowing down when this week is below the earlier average", () => {
    expect(velocity(net([...Array(7).fill(3), ...Array(7).fill(1)]), 700)).toEqual({ thisWeek: 0.01, priorWeeks: 0.03, accelerating: false });
  });
  it("has nothing to compare with fewer than two weeks", () => {
    expect(velocity(net(Array(13).fill(1)), 100)).toEqual({ thisWeek: 0.07, priorWeeks: null, accelerating: null });
  });
  it("works from exactly one week and one follower", () => {
    expect(velocity(net(Array(7).fill(1)), 1)).toEqual({ thisWeek: 7, priorWeeks: null, accelerating: null });
  });
  it("is not accelerating when this week equals the earlier average", () => {
    expect(velocity(net(Array(14).fill(2)), 100)).toEqual({ thisWeek: 0.14, priorWeeks: 0.14, accelerating: false });
  });
  it("needs a week of data and followers", () => {
    expect(velocity(net(Array(6).fill(1)), 100)).toBeNull();
    expect(velocity(net(Array(7).fill(1)), 0)).toBeNull();
  });
});

describe("reach", () => {
  it("splits reach into followers and discovery", () => {
    expect(reachSplit({ FOLLOWER: 124, NON_FOLLOWER: 4876 })).toEqual({ followers: 124, nonFollowers: 4876, nonFollowerShare: 0.9752 });
    expect(reachSplit({})).toEqual({ followers: 0, nonFollowers: 0, nonFollowerShare: null });
  });
  it("lists formats by reach and drops empty ones", () => {
    expect(reachByType({ STORY: 101, REEL: 4900, AD: 0, CAROUSEL_CONTAINER: 177, POST: 1 })).toEqual([
      { type: "REEL", reach: 4900 },
      { type: "CAROUSEL_CONTAINER", reach: 177 },
      { type: "STORY", reach: 101 },
      { type: "POST", reach: 1 },
    ]);
  });
});

describe("audience", () => {
  it("turns counts into shares", () => {
    expect(shares({ a: 1, b: 3 })).toEqual({ a: 0.25, b: 0.75 });
    expect(shares({ a: 0 })).toEqual({ a: 0 });
  });

  const split = (followers: Record<string, number> | null, reached: Record<string, number> | null, engaged: Record<string, number> | null): AudienceSplit => ({ followers, reached, engaged });

  it("lines up the three audiences by key", () => {
    expect(shareRows(split({ x: 3, y: 1 }, { x: 1, y: 1 }, null), ["y", "x", "z"])).toEqual([
      { key: "y", followers: 0.25, reached: 0.5, engaged: null },
      { key: "x", followers: 0.75, reached: 0.5, engaged: null },
      { key: "z", followers: 0, reached: 0, engaged: null },
    ]);
  });

  it("keeps only the given keys of every audience", () => {
    expect(only(split({ F: 141, M: 359, U: 2302 }, null, { F: 1, U: 9 }), ["F", "M"])).toEqual(split({ F: 141, M: 359 }, null, { F: 1 }));
  });

  it("counts a key an audience lacks as zero", () => {
    expect(shareRows(split({ x: 1 }, { x: 1 }, { y: 1 }), ["x"])).toEqual([{ key: "x", followers: 1, reached: 1, engaged: 0 }]);
  });

  it("picks the biggest places by followers, then by engagement", () => {
    const cities = split({ Minsk: 1, Riga: 36, London: 5 }, { Minsk: 10 }, { Paris: 30, Minsk: 26, Oslo: 40 });
    expect(topKeys(cities, 5)).toEqual(["Riga", "London", "Minsk", "Oslo", "Paris"]);
    expect(topKeys(cities, 2)).toEqual(["Riga", "London"]);
    expect(topKeys(split(null, null, null), 3)).toEqual([]);
  });

  it("starts age rows with the youngest band", () => {
    expect(AGE_BANDS[0]).toBe("13-17");
    expect(AGE_BANDS.at(-1)).toBe("65+");
  });

  it("says in words where engagement pulls away from the follower base", () => {
    const age = split(
      { "18-24": 13, "25-34": 57, "35-44": 20, "45-54": 10 },
      { "18-24": 23, "25-34": 43, "35-44": 19, "45-54": 15 },
      { "18-24": 15, "25-34": 45, "35-44": 30, "45-54": 10 },
    );
    const gender = split({ F: 29, M: 71 }, { F: 38, M: 62 }, { F: 47, M: 53 });
    const city = split({ "Riga, Riga": 36 }, { "Minsk, Minsk Region": 5 }, { "Minsk, Minsk Region": 26, "Riga, Riga": 1, "Paris, Île-de-France": 73 });
    expect(takeaways(age, gender, city)).toEqual([
      "Самая вовлечённая аудитория — 35-44: 20% подписчиков, но 30% всего вовлечения.",
      "Много охвата в 18-24 (23% охвата), но вовлекаются слабее: 15% вовлечения.",
      "Контент приводит новых зрителей 18-24: 23% охвата при 13% подписчиков, и они вовлекаются.",
      "Женщины — 29% подписчиков, но 47% вовлечённых: вовлекаются выше своей доли.",
      "Paris — главный город по вовлечению (73% вовлечённых).",
    ]);
  });

  const none = split(null, null, null);
  const ageOnly = (age: AudienceSplit) => takeaways(age, none, none);

  it("names the first band when two engage equally above their share", () => {
    expect(ageOnly(split({ a: 1, b: 1, c: 2 }, null, { a: 2, b: 2, c: 0 }))).toEqual(["Самая вовлечённая аудитория — a: 25% подписчиков, но 50% всего вовлечения."]);
  });

  it("counts a band with exactly 5% of followers", () => {
    expect(ageOnly(split({ x: 5, y: 95 }, null, { x: 10, y: 90 }))).toEqual(["Самая вовлечённая аудитория — x: 5% подписчиков, но 10% всего вовлечения."]);
  });

  it("ignores reach below 15% when looking for cold bands", () => {
    expect(ageOnly(split({ p: 10, q: 90 }, { p: 14, q: 86 }, { p: 2, q: 98 }))).toEqual(["Самая вовлечённая аудитория — q: 90% подписчиков, но 98% всего вовлечения."]);
  });

  it("counts a band with exactly 15% of reach as reached", () => {
    expect(ageOnly(split({ p: 15, q: 85 }, { p: 15, q: 85 }, { p: 5, q: 95 }))).toEqual([
      "Самая вовлечённая аудитория — q: 85% подписчиков, но 95% всего вовлечения.",
      "Много охвата в p (15% охвата), но вовлекаются слабее: 5% вовлечения.",
    ]);
  });

  it("calls a band new only when it engages at least as much as it follows, from a 5-point gap", () => {
    expect(ageOnly(split({ a: 25, b: 50, c: 25 }, { a: 30, b: 30, c: 40 }, { a: 25, b: 65, c: 10 }))).toEqual([
      "Самая вовлечённая аудитория — b: 50% подписчиков, но 65% всего вовлечения.",
      "Много охвата в c (40% охвата), но вовлекаются слабее: 10% вовлечения.",
      "Контент приводит новых зрителей a: 30% охвата при 25% подписчиков, и они вовлекаются.",
    ]);
  });

  it("compares only women and men, from 10% of followers and a 10-point gap", () => {
    expect(takeaways(none, split({ F: 45, M: 45, U: 10 }, null, { F: 40, M: 40, U: 20 }), none)).toEqual([]);
    expect(takeaways(none, split({ F: 10, M: 90 }, null, { F: 20, M: 80 }), none)).toEqual(["Женщины — 10% подписчиков, но 20% вовлечённых: вовлекаются выше своей доли."]);
  });

  it("names the top city from 10% of engagement, and none without engagement", () => {
    const tenCities = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`C${i}, Region`, 1]));
    expect(takeaways(none, none, split(null, null, tenCities))).toEqual(["C0 — главный город по вовлечению (10% вовлечённых)."]);
    expect(takeaways(none, none, split(null, null, {}))).toEqual([]);
  });

  it("stays quiet when audiences match or are missing", () => {
    const even = split({ a: 1, b: 1 }, { a: 1, b: 1 }, { a: 1, b: 1 });
    expect(takeaways(even, split({ F: 1, M: 1 }, null, { F: 1, M: 1 }), split({ X: 9, Y: 1 }, null, null))).toEqual([]);
    expect(takeaways(split(null, null, null), split(null, null, null), split(null, null, null))).toEqual([]);
  });
});
