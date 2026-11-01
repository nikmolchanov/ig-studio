import { describe, expect, it } from "vitest";
import { DemoSource } from "../src/instagram/demo.ts";

const now = new Date("2026-10-27T12:00:00Z");

describe("DemoSource", () => {
  it("is not live and returns the same account every time", async () => {
    const a = new DemoSource(now);
    const b = new DemoSource(now);
    expect(a.live).toBe(false);
    expect(await a.posts(5)).toEqual(await b.posts(5));
    expect((await a.profile()).followers).toBeGreaterThan(0);
  });

  it("returns posts newest first, all in the past", async () => {
    const posts = await new DemoSource(now).posts(30);
    expect(posts).toHaveLength(30);
    expect(posts.every((p, i) => i === 0 || p.postedAt <= posts[i - 1]!.postedAt)).toBe(true);
    expect(posts[0]!.postedAt.getTime()).toBeLessThan(now.getTime());
  });

  it("gives reels total watch time and feed posts follows and profile visits", async () => {
    const demo = new DemoSource(now);
    const posts = await demo.posts(36);
    const reel = posts.find((p) => p.surface === "REELS")!;
    const feed = posts.find((p) => p.surface === "FEED")!;
    const r = await demo.postInsights(reel.id);
    expect(r.totalWatchMs).toBe(r.avgWatchMs! * r.views!);
    expect(r.follows).toBeUndefined();
    const f = await demo.postInsights(feed.id);
    expect(f.follows).toBeGreaterThanOrEqual(0);
    expect(f.profileVisits).toBeGreaterThanOrEqual(f.follows!);
    expect(f.totalWatchMs).toBeUndefined();
  });

  it("scales account totals with the period and varies them by day", async () => {
    const demo = new DemoSource(now);
    const day = (d: number) => new Date(Date.UTC(2026, 9, d));
    const week = await demo.accountTotal("reach", "follow_type", day(1), day(8));
    const month = await demo.accountTotal("reach", "follow_type", day(1), day(31));
    expect(month.NON_FOLLOWER!).toBeGreaterThan(week.NON_FOLLOWER! * 2);
    expect(week.NON_FOLLOWER!).toBeGreaterThan(week.FOLLOWER!);
    const days = await Promise.all([1, 2, 3, 4, 5].map((d) => demo.accountTotal("follows_and_unfollows", "follow_type", day(d), day(d + 1))));
    expect(new Set(days.map((d) => d.FOLLOWER)).size).toBeGreaterThan(1);
    expect(await demo.accountTotal("reach", "media_product_type", day(1), day(31))).toHaveProperty("REEL");
  });

  it("sums reach, visits and link taps over a period, more for a longer one", async () => {
    const demo = new DemoSource(now);
    const day = (d: number) => new Date(Date.UTC(2026, 9, d));
    const [reach, visits, taps] = await Promise.all((["reach", "profile_views", "website_clicks"] as const).map((m) => demo.accountSum(m, day(1), day(31))));
    expect(reach).toBeGreaterThan(visits!);
    expect(visits).toBeGreaterThan(taps!);
    expect(await demo.accountSum("profile_views", day(1), day(8))).toBeLessThan(visits!);
  });

  it("has conversations: one waiting for an answer, one too old to answer, one answered", async () => {
    const demo = new DemoSource(now);
    const threads = await demo.conversations("demo");
    expect(threads.map((t) => [t.username, t.messages.at(-1)!.mine])).toEqual([["anna.creates", false], ["max_films", false], ["kate_design", true]]);
    expect(threads[1]!.messages[0]!.at).toEqual(new Date(now.getTime() - 50 * 3_600_000));
    expect(threads[0]).toMatchObject({ id: "demo-thread-1", userId: "demo-user-anna.creates" });
  });

  it("has demographics for every audience and key", async () => {
    const demo = new DemoSource(now);
    for (const audience of ["followers", "engaged", "reached"] as const)
      for (const key of ["age", "gender", "country", "city"] as const) expect(Object.keys(await demo.demographics(audience, key)).length).toBeGreaterThan(1);
  });

  it("gives every post reach and a daily series of the requested length", async () => {
    const demo = new DemoSource(now);
    const [post] = await demo.posts(1);
    expect((await demo.postInsights(post!.id)).reach).toBeGreaterThan(0);
    const days = await demo.accountDaily("follower_count", 14, now);
    expect(days).toHaveLength(14);
    expect(days.at(-1)!.date).toBe("2026-10-26");
  });

  it("keeps a reply and a hidden flag it was given", async () => {
    const demo = new DemoSource(now);
    const [post] = await demo.posts(1);
    const [comment] = await demo.comments(post!.id);
    await demo.reply(comment!.id, "thanks");
    await demo.setHidden(comment!.id, true);
    const [after] = await demo.comments(post!.id);
    expect(after!.hidden).toBe(true);
    expect(after!.replies.at(-1)!.text).toBe("thanks");
  });

  it("publishes by creating a container once and returning a media id", async () => {
    const demo = new DemoSource(now);
    const containers: string[] = [];
    const id = await demo.publish({ kind: "image", imageUrl: "https://x", caption: "" }, null, (c) => containers.push(c));
    expect(id).toMatch(/^demo-media-/);
    expect(containers).toHaveLength(1);
  });
});

describe("DemoSource messaging", () => {
  it("pretends to deliver messages and that everyone follows", async () => {
    const demo = new DemoSource(now);
    expect(await demo.sendPrivateReply("demo-1-c3", "x")).toBe("demo-user-demo-1-c3");
    await demo.sendMessage("demo-user-demo-1-c3", "y");
    expect(await demo.incomingMessages("demo", now)).toEqual([]);
    expect(await demo.followsMe("demo-user-1")).toBe(true);
  });
});
