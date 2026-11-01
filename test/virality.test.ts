import { describe, expect, it } from "vitest";
import type { Post, PostInsights as Insights, ViewSnapshot } from "../src/domain/types.ts";
import {
  analyze,
  groupLift,
  headline,
  level,
  nicheBrief,
  normals,
  recommend,
  scorePosts,
  traitsOf,
  viewsAtAge,
  type Findings,
  type HotPost,
  type Lift,
  type PostRef,
  type PostVirality,
  type Tip,
  type ViralityReport,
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
    const text = report.recommendations.map((t) => t.text).join("\n");
    expect(text).toContain("Горячая серия");
    expect(text).toContain("Темы, которые у вас работают");
    expect(text).toContain("Второй шанс");
    expect(text).toContain("Репостов мало");
  });
  it("links every tip that is about posts to those posts", () => {
    const hot = report.recommendations.find((t) => t.text.startsWith("Горячая серия"))!;
    expect(hot.posts.map((p) => p.id)).toEqual(["d0"]);
    expect(hot.posts[0]!.permalink).toBe(report.hotStreak[0]!.post.permalink);
    const second = report.recommendations.find((t) => t.text.startsWith("Второй шанс"))!;
    expect(second.posts.map((p) => p.id)).toEqual(["d3"]);
    expect(report.recommendations.find((t) => t.text.startsWith("Темы, которые"))!.posts.length).toBeGreaterThan(0);
  });
  it("gives every topic and trait up to three example posts, best first", () => {
    for (const lift of [...report.topics, ...report.traits]) {
      expect(lift.examples.length).toBeGreaterThan(0);
      expect(lift.examples.length).toBeLessThanOrEqual(Math.min(3, lift.posts));
      const multiples = lift.examples.map((e) => e.multiple!);
      expect(multiples).toEqual([...multiples].sort((a, b) => b - a));
    }
    const topic = report.topics[0]!;
    const members = report.posts.filter((p) => p.topics.includes(topic.key)).map((p) => p.post.id);
    expect(topic.examples.every((e) => members.includes(e.id))).toBe(true);
    const rated = report.posts.filter((p) => p.mature && p.multiple !== null && p.topics.includes(topic.key));
    expect(topic.examples[0]!.multiple).toBe(Math.max(...rated.map((p) => p.multiple!)));
  });
  it("seeds a niche research request with the account's own topics", () => {
    const brief = nicheBrief(report, "Дрон-видео из путешествий");
    expect(brief).toContain("#drone");
    expect(brief).toContain("О профиле: Дрон-видео из путешествий");
  });
});

// ---------- exact values and boundaries ----------

const at = (daysAgo: number) => new Date(NOW.getTime() - daysAgo * DAY);
const byId = (rows: PostVirality[]) => new Map(rows.map((r) => [r.post.id, r]));
const pointsOf = (r: PostVirality) => Object.fromEntries(r.drivers.map((d) => [d.signal, d.points]));
const driver = (r: PostVirality, signal: string) => r.drivers.find((d) => d.signal === signal);

describe("level", () => {
  it("has its boundaries at 35, 55 and 75", () => {
    expect([34, 35, 54, 55, 74, 75].map(level)).toEqual(["low", "medium", "medium", "high", "high", "very_high"]);
  });
});

describe("score arithmetic", () => {
  // Normal 1000 views; shares 2 per 100 likes, saves 1% of reach, comments 5 per 100 likes.
  const typical = (id: string): [Post, Insights] => [post(id, 5), { views: 1000, reach: 800, shares: 2, saved: 8 }];
  const rows: [Post, Insights][] = [
    typical("a"),
    typical("b"),
    typical("c"),
    typical("d"),
    [post("top", 5), { views: 8000, reach: 8000, shares: 2, saved: 80 }],
    [post("half", 5), { views: 1500, reach: 1500, shares: 2, saved: 15 }],
    [post("five", 5), { views: 5000, reach: 5000, shares: 2, saved: 50 }],
    [post("flop", 5, "", 100, 0), { views: 250, reach: 250, shares: 0, saved: 0, skipRate: 0.9 }],
  ];
  const scored = byId(scorePosts({ posts: rows.map((r) => r[0]), insights: Object.fromEntries(rows.map(([p, i]) => [p.id, i])), now: NOW }));

  it("adds the points of every driver to 50", () => {
    const top = scored.get("top")!;
    expect(pointsOf(top)).toEqual({ views: 42, shares: 0, saves: 0, comments: 0 });
    expect(top.score).toBe(92);
  });
  it("rounds points to one decimal", () => {
    expect(pointsOf(scored.get("half")!).views).toBe(8.2); // 14 × log2(1.5)
  });
  it("never goes below 0", () => {
    const flop = scored.get("flop")!;
    expect(pointsOf(flop)).toEqual({ views: -28, shares: -16, saves: -10, comments: -6, skip: -10 });
    expect(flop.score).toBe(0);
  });
  it("smooths a zero rate against the account's rate", () => {
    expect(driver(scored.get("flop")!, "shares")!.vsNormal).toBeCloseTo(0.002 / 0.022, 9);
  });
  it("keeps the raw rates as driver values", () => {
    const top = scored.get("top")!;
    expect(driver(top, "comments")!.value).toBe(0.05);
    expect(driver(top, "saves")!.value).toBe(0.01);
    expect(driver(top, "shares")!.value).toBe(0.02);
  });
  it("calls exactly 5× normal a breakout", () => {
    expect(scored.get("five")!.multiple).toBe(5);
    expect(scored.get("five")!.breakout).toBe(true);
  });
});

describe("scoring without a normal", () => {
  const young = (id: string) => post(id, 0.1, "", 0, 3);
  const ids = ["s0", "s30", "s435", "s90"];
  const skips = [0, 0.3, 0.435, 0.9];
  const rows = scorePosts({
    posts: ids.map((id) => young(id)),
    insights: Object.fromEntries(ids.map((id, i) => [id, { views: 10, saved: 5, skipRate: skips[i]! }])),
    now: NOW,
  });

  it("gives no points to a signal that has nothing to compare with", () => {
    const r = rows[0]!;
    expect(r.multiple).toBeNull();
    expect(driver(r, "views")!.points).toBe(0);
    expect(driver(r, "comments")!.points).toBe(0);
  });
  it("counts comments per like with at least one like, and saves only with reach", () => {
    expect(driver(rows[0]!, "comments")!.value).toBe(3);
    expect(rows[0]!.drivers.map((d) => d.signal)).not.toContain("saves");
  });
  it("scores skip rate against the playbook: 57% is 0, 30% is +10, capped at -10 and +15", () => {
    expect(rows.map((r) => driver(r, "skip")!.points)).toEqual([15, 10, 5, -10]);
    expect(rows[1]!.score).toBe(60);
  });
});

describe("view history", () => {
  const postedAt = at(1);
  const snap = (hours: number, views: number, postId = "p"): ViewSnapshot => ({ postId, at: new Date(postedAt.getTime() + hours * HOUR), views });

  it("reads unsorted snapshots, exact at a snapshot and at posting time", () => {
    const snaps = [snap(6, 1000), snap(2, 100), snap(4, 300)];
    expect(viewsAtAge(snaps, postedAt, 3)).toBe(200);
    expect(viewsAtAge(snaps, postedAt, 5)).toBe(650);
    expect(viewsAtAge(snaps, postedAt, 0)).toBe(0);
    expect(viewsAtAge(snaps, postedAt, 6)).toBe(1000);
  });
  it("takes velocity from the last two snapshots in time order", () => {
    const p = post("p", 1);
    const velocity = (snapshots: ViewSnapshot[]) => scorePosts({ posts: [p], insights: { p: { views: 900 } }, snapshots, now: NOW })[0]!.velocity;
    expect(velocity([snap(3, 700), snap(1, 100), snap(4, 1500), snap(2, 300)])).toBe(800);
    expect(velocity([snap(3, 900)])).toBeNull();
    expect(velocity([snap(3, 900), snap(3, 900)])).toBeNull();
  });

  describe("pace", () => {
    const y = post("y", 0.25); // 6 hours old
    const others = ["c1", "c2", "c3"].map((id) => post(id, 10));
    const paceWith = (third: ViewSnapshot[]) => {
      const snapshots = [
        ...["c1", "c2"].map((id) => ({ postId: id, at: new Date(others[0]!.postedAt.getTime() + 12 * HOUR), views: 600 })),
        ...third,
      ];
      const insights = { y: { views: 1200 }, c1: { views: 1000 }, c2: { views: 1000 }, c3: { views: 1000 } };
      return scorePosts({ posts: [y, ...others], insights, snapshots, now: NOW }).find((r) => r.post.id === "y")!.pace;
    };
    const c3 = (hours: number, views: number) => [{ postId: "c3", at: new Date(others[2]!.postedAt.getTime() + hours * HOUR), views }];

    it("needs three other posts that reached the same age", () => {
      expect(paceWith(c3(2, 50))).toBeNull(); // c3 has no snapshot at 6 hours or later
      expect(paceWith(c3(12, 600))).toBe(4);
    });
    it("leaves out a post with no views yet at that age, and keeps one with a single view", () => {
      expect(paceWith(c3(12, 0))).toBeNull();
      expect(paceWith(c3(12, 2))).toBe(4); // median of 300, 300, 1
    });
  });

  it("judges a mature post by views even when it has a pace", () => {
    const m = post("m", 100 / 24);
    const old = ["o1", "o2", "o3"].map((id) => post(id, 300 / 24));
    const snapshots = old.flatMap((p) => [24, 250].map((h) => ({ postId: p.id, at: new Date(p.postedAt.getTime() + h * HOUR), views: h * 10 })));
    const insights = Object.fromEntries([m, ...old].map((p) => [p.id, { views: 1000 }]));
    const row = scorePosts({ posts: [m, ...old], insights, snapshots, now: NOW }).find((r) => r.post.id === "m")!;
    expect(row.pace).not.toBeNull();
    expect(row.drivers[0]!.signal).toBe("views");
  });
});

describe("the normal", () => {
  it("counts a post exactly 48 hours old as mature, for views and for rates", () => {
    const posts = [post("edge", 2, "", 100), post("old", 3, "", 100)];
    const insights = { edge: { views: 3000, shares: 10 }, old: { views: 1000, shares: 2 } };
    expect(normals(posts, insights, NOW).REELS).toBe(2000);
    const rows = byId(scorePosts({ posts, insights, now: NOW }));
    const old = rows.get("old")!;
    expect(rows.get("edge")!.mature).toBe(true);
    expect(driver(old, "shares")!.vsNormal).toBeCloseTo((0.02 + 0.006) / (0.06 + 0.006), 9);
  });
  it("takes the 20 newest mature posts, in whatever order they come", () => {
    // Newest 20: ten at 100 and ten at 200, median 150. The 21st, oldest, has 1000.
    const posts = Array.from({ length: 21 }, (_, i) => post(`p${i}`, 3 + i));
    const views = [100, ...Array(9).fill(100), ...Array(10).fill(200), 1000];
    const insights = Object.fromEntries(posts.map((p, i) => [p.id, { views: views[i]! }]));
    const shuffled = [posts[1]!, ...posts.slice(2, 12), posts[20]!, ...posts.slice(12, 20), posts[0]!];
    expect(normals(posts, insights, NOW).REELS).toBe(150);
    expect(normals(shuffled, insights, NOW).REELS).toBe(150);
    expect(normals([...posts].reverse(), insights, NOW).REELS).toBe(150);
  });
});

describe("groupLift with a zero", () => {
  it("ignores a post with no views", () => {
    expect(groupLift([0, 2])).toBeCloseTo(2 ** (1 / 3), 12);
  });
});

describe("topic trends", () => {
  // Normal stays 1000: most posts sit at 1000.
  const spec: [string, number, number][] = [
    ["#iota", 10, 1000], ["#iota", 40, 1000],
    ["#alpha", 10, 1953.125], ["#alpha", 40, 1000],
    ["#beta", 10, 512], ["#beta", 40, 1000],
    ["#gamma", 30, 2000], ["#gamma", 40, 1000],
    ["#delta", 5, 1000], ["#delta", 10, 1000],
    ["#epsilon", 40, 2000], ["#epsilon", 50, 2000],
    ["#zeta", 10, 2000], ["#zeta", 40, 2000],
    ["#eta", 10, 1000], ["#eta", 40, 1000], ["#eta", 50, 1000],
    ["", 3, 6000],
    ...Array.from({ length: 6 }, (_, i): [string, number, number] => ["", 4 + i, 1000]),
    ["#alpha", 0.5, 100000], // young: not rated
  ];
  const posts = spec.map(([caption, days], i) => post(`t${i}`, days, caption));
  const insights = Object.fromEntries(spec.map(([, , views], i) => [`t${i}`, { views }]));
  const report = analyze({ posts, insights, now: NOW });
  const topic = (key: string) => report.topics.find((t) => t.key === key)!;

  it("names the trend of each topic: last 30 days against before", () => {
    expect(topic("alpha").trend).toBe("rising"); // change exactly 1.25
    expect(topic("beta").trend).toBe("falling"); // change exactly 0.8
    expect(topic("gamma").trend).toBe("rising"); // a post exactly 30 days old is recent
    expect(topic("delta").trend).toBe("new");
    expect(topic("epsilon").trend).toBe("steady"); // nothing recent
    expect(topic("zeta").trend).toBe("steady"); // ×2 both before and after
  });
  it("counts only mature posts and knows when the topic was last used", () => {
    expect(topic("alpha").posts).toBe(2);
    expect(topic("alpha").lastPostedDaysAgo).toBe(10);
    expect(topic("delta").lastPostedDaysAgo).toBe(5);
  });
  it("orders topics by lift, then by number of posts", () => {
    expect(report.topics.map((t) => t.key)).toEqual(["epsilon", "zeta", "gamma", "alpha", "eta", "iota", "delta", "beta"]);
  });
  it("reports the share of breakouts among rated posts and sorts posts by score", () => {
    expect(report.breakoutRate).toBeCloseTo(1 / 24, 12);
    const scores = report.posts.map((p) => p.score);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
  });
});

describe("format traits", () => {
  const trait = (caption: string, group: string) => traitsOf(post("p", 1, caption)).find((t) => t.startsWith(group));
  it("splits captions at 125 characters", () => {
    expect(trait("a".repeat(124), "caption:")).toBe("caption:short");
    expect(trait("a".repeat(125), "caption:")).toBe("caption:long");
  });
  it("counts hashtags as none, one to five, six or more", () => {
    expect(trait("plain", "hashtags:")).toBe("hashtags:0");
    expect(trait("#a #b #c #d #e", "hashtags:")).toBe("hashtags:1-5");
    expect(trait("#a #b #c #d #e #f", "hashtags:")).toBe("hashtags:6+");
  });
  it("counts Saturday as the weekend", () => {
    const p = post("p", 0, "x");
    p.postedAt = new Date("2026-10-24T10:00:00Z"); // Saturday
    expect(traitsOf(p)).toContain("day:weekend");
  });
});

describe("headline", () => {
  it("keeps 60 characters, cuts longer lines to 57 and an ellipsis, names an empty caption", () => {
    expect(headline(post("p", 1, "a".repeat(60)))).toBe("a".repeat(60));
    expect(headline(post("p", 1, "b".repeat(61)))).toBe(`${"b".repeat(57)}…`);
    expect(headline(post("p", 1, ""))).toBe("(без подписи)");
  });
});

describe("hot streak and second life", () => {
  const fillers = Array.from({ length: 20 }, (_, i) => post(`f${i}`, 3 + i * 0.1));
  const extra: [string, number, number][] = [
    ["h14", 14, 3000],
    ["h3", 3, 5000],
    ["l60", 60, 5000],
    ["l59", 59, 6000],
    ["l70", 70, 4900],
    ["l80", 80, 7000],
  ];
  const posts = [...fillers, ...extra.map(([id, days]) => post(id, days))];
  const insights = Object.fromEntries([...fillers.map((p) => [p.id, { views: 1000 }]), ...extra.map(([id, , v]) => [id, { views: v }])]);
  const report = analyze({ posts, insights, now: NOW });

  it("includes a 3× post exactly 14 days old, biggest first", () => {
    expect(report.hotStreak.map((h) => [h.post.id, h.multiple])).toEqual([
      ["h3", 5],
      ["h14", 3],
    ]);
  });
  it("offers breakouts at least 60 days old a second life, biggest first", () => {
    expect(report.secondLife.map((p) => p.post.id)).toEqual(["l80", "l60"]);
  });
  it("puts a young post with a strong pace on the hot streak by its pace", () => {
    const y = post("y", 0.25);
    const old = ["a", "b", "c"].map((id) => post(id, 10));
    const snapshots = old.map((p) => ({ postId: p.id, at: new Date(p.postedAt.getTime() + 12 * HOUR), views: 600 }));
    const ins = { y: { views: 1200 }, a: { views: 1000 }, b: { views: 1000 }, c: { views: 1000 } };
    expect(analyze({ posts: [y, ...old], insights: ins, snapshots, now: NOW }).hotStreak.map((h) => [h.post.id, h.multiple])).toEqual([["y", 4]]);
  });
});

describe("recommend", () => {
  const findings = (over: Partial<Findings>): Findings => ({
    generatedAt: NOW,
    normals: {},
    breakoutRate: null,
    posts: [],
    topics: [],
    traits: [],
    hotStreak: [],
    secondLife: [],
    ...over,
  });
  const ref = (id: string): PostRef => ({ id, permalink: `https://instagram.com/p/${id}`, title: id, multiple: 1 });
  const lift = (key: string, value: number, over: Partial<Lift> = {}): Lift => ({
    key,
    label: key.toUpperCase(),
    posts: 2,
    lift: value,
    breakouts: 0,
    trend: "steady",
    lastPostedDaysAgo: 1,
    examples: [ref(`${key}-1`), ref(`${key}-2`)],
    ...over,
  });
  const texts = (tips: Tip[]) => tips.map((t) => t.text);
  const ids = (tip: Tip | undefined) => tip!.posts.map((p) => p.id);
  const virality = (over: object) => ({ mature: true, insights: {}, drivers: [], ...over }) as unknown as PostVirality;

  it("says nothing without findings", () => {
    expect(texts(recommend(findings({}), new Map()))).toEqual([]);
  });
  it("follows up the two hottest posts, naming up to three of their topics", () => {
    const hot = (id: string, multiple: number): HotPost => ({ post: post(id, 1, `Пост ${id}`), multiple, followUpBy: NOW, topics: ["a", "b", "c", "d"] });
    const tips = recommend(findings({ hotStreak: [hot("1", 9), hot("2", 4), hot("3", 3)] }), new Map([["a", "A"], ["b", "B"], ["c", "C"], ["d", "D"]]));
    expect(tips).toHaveLength(2);
    expect(tips[0]!.text).toContain("«Пост 1» набирает ×9.0 к норме. Выпустите продолжение на ту же тему (A, B, C) до ");
    expect(tips[1]!.text).toContain("«Пост 2» набирает ×4.0");
    expect(ids(tips[0])).toEqual(["1"]);
    expect(tips[0]!.posts[0]).toMatchObject({ title: "Пост 1", multiple: 9 });
  });
  it("lists winning topics from ×1.3 and the ones not posted for 21 days or more", () => {
    const topics = [
      lift("a", 1.3, { trend: "rising", lastPostedDaysAgo: 30 }),
      lift("b", 1.29, { trend: "rising" }),
      lift("c", 2, { lastPostedDaysAgo: 5 }),
      lift("d", 1.5, { lastPostedDaysAgo: 21 }),
      lift("e", 1.4, { lastPostedDaysAgo: 20 }),
      lift("f", 1.35),
    ];
    const tips = recommend(findings({ topics }), new Map());
    expect(texts(tips)).toEqual([
      "Темы, которые у вас работают: A ×1.3 ↑, C ×2.0, D ×1.5, E ×1.4. Держите их в плане.",
      "«A» даёт ×1.3, но последний пост был 30 дн. назад — пора вернуться к теме.",
      "«D» даёт ×1.5, но последний пост был 21 дн. назад — пора вернуться к теме.",
    ]);
    expect(ids(tips[0])).toEqual(["a-1", "c-1", "d-1", "e-1"]); // the best example of each listed topic
    expect(ids(tips[1])).toEqual(["a-1", "a-2"]);
  });
  it("lists falling topics at ×0.8 or less with three posts or more", () => {
    const topics = [lift("a", 0.8, { posts: 3 }), lift("b", 0.79, { posts: 2 }), lift("c", 0.81, { posts: 5 }), lift("d", 0.5, { posts: 4 })];
    const tips = recommend(findings({ topics }), new Map());
    expect(texts(tips)).toEqual(["Проседают: A ×0.8, D ×0.5. Меняйте подачу или снимайте реже."]);
    expect(ids(tips[0])).toEqual(["a-1", "d-1"]);
  });
  it("compares the best and worst option of a trait group when they differ by 1.3× or more", () => {
    const traits = [
      lift("caption:long", 0.65, { label: "Длинная подпись" }),
      lift("caption:blank", 0.5, { label: "Без подписи" }),
      lift("surface:REELS", 2, { label: "Рилс" }),
      lift("surface:FEED", 1.9, { label: "Лента" }),
      lift("surface:AD", 1, { label: "Реклама" }),
      lift("hashtags:0", 3, { label: "Без хэштегов" }),
    ];
    const tips = recommend(findings({ traits }), new Map());
    expect(texts(tips)).toEqual([
      "Длинная подпись: ×0.7 против ×0.5 у варианта «без подписи».",
      "Рилс: ×2.0 против ×1.0 у варианта «реклама».",
    ]);
    expect(ids(tips[1])).toEqual(["surface:REELS-1", "surface:REELS-2"]);
  });
  it("asks for shares below 1 per 55 likes", () => {
    const shares = (value: number, id = "s") => virality({ post: post(id, 3), multiple: 1, drivers: [{ signal: "shares", value, vsNormal: 1, points: 0 }] });
    expect(texts(recommend(findings({ posts: [shares(1 / 55)] }), new Map()))).toEqual([]);
    const tips = recommend(findings({ posts: [shares(0.01, "a"), shares(0.004, "b"), shares(0.02, "c"), shares(0.03, "d"), virality({ mature: false, drivers: [{ signal: "shares", value: 0, vsNormal: 1, points: 0 }] })] }), new Map());
    expect(tips).toHaveLength(1);
    expect(tips[0]!.text).toMatch(/^Репостов мало: 1\.5 на 100 лайков\./);
    expect(ids(tips[0])).toEqual(["b", "a", "c"]); // fewest shares first
  });
  it("asks for a stronger opening when more than 45% skip, counting only reels that report it", () => {
    const skip = (skipRate?: number, id = "k") => virality({ post: post(id, 3), multiple: 1, insights: skipRate === undefined ? {} : { skipRate } });
    expect(texts(recommend(findings({ posts: [skip(0.45)] }), new Map()))).toEqual([]);
    const tips = recommend(findings({ posts: [skip(0.5, "a"), skip(0.5, "b"), skip(), skip(0.9, "c"), skip(0.4, "d")] }), new Map());
    expect(texts(tips)).toEqual(["Первые 3 секунды теряют 50% зрителей. Начинайте с самого сильного кадра, а не с подводки."]);
    expect(ids(tips[0])).toEqual(["c", "a", "b"]); // most skipped first
  });
  it("names the age of a second-life post in days", () => {
    const old = virality({ post: post("o", 62.5, "Старый хит"), multiple: 6, ageHours: 1500 });
    const tips = recommend(findings({ secondLife: [old] }), new Map());
    expect(texts(tips)).toEqual(["Второй шанс: «Старый хит» (×6.0, 63 дн. назад) — перемонтируйте с новым началом и выложите снова."]);
    expect(ids(tips[0])).toEqual(["o"]);
  });
});

describe("nicheBrief boundaries", () => {
  it("puts a topic at exactly ×1 among the working ones and the first weaker one among the others", () => {
    const t = (label: string, lift: number): Lift => ({ key: label, label, posts: 2, lift, breakouts: 0, trend: "steady", lastPostedDaysAgo: 1, examples: [] });
    const brief = nicheBrief({ topics: [t("ровно", 1), t("ниже", 0.99)] } as ViralityReport, "");
    expect(brief).toContain("Мои темы, которые работают лучше нормы: ровно (×1.0, 2 постов).");
    expect(brief).toContain("Темы ниже нормы: ниже (×1.0).");
    expect(brief).not.toContain("О профиле");
  });
});
