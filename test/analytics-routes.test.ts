import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DemoSource } from "../src/instagram/demo.ts";
import { createApp } from "../src/server/app.ts";
import { createContext } from "../src/server/context.ts";

const now = new Date("2026-10-27T12:00:00Z");
const DAY_MS = 86_400_000;

function setup(clock: () => Date = () => now) {
  const dir = mkdtempSync(join(tmpdir(), "ig-analytics-"));
  const pluginDir = join(import.meta.dirname, "../vendor/instagram-agent");
  const ctx = createContext({ dataDir: dir, dbPath: ":memory:", pluginDir, voicePath: join(dir, "voice.md"), claudeBin: "claude", now: clock });
  return { app: createApp(ctx), ctx };
}

afterEach(() => vi.restoreAllMocks());

describe("GET /api/analytics/:tab", () => {
  it("rejects an unknown tab and a period outside 7, 14, 30, 90 days", async () => {
    const { app } = setup();
    await request(app).get("/api/analytics/nope").expect(400);
    await request(app).get("/api/analytics/constructor").expect(400);
    await request(app).get("/api/analytics/content?days=10").expect(400);
  });

  it("defaults to 30 days", async () => {
    const { app } = setup();
    expect((await request(app).get("/api/analytics/timing").expect(200)).body).toMatchObject({ live: false, range: 30 });
  });

  it("builds follower growth from follows and unfollows per day", async () => {
    const { app } = setup();
    const { body } = await request(app).get("/api/analytics/growth?days=14").expect(200);
    expect(body.followers).toBe(12480);
    expect(body.days).toHaveLength(14);
    expect(body.days[0].date).toBe("2026-10-13");
    expect(body.days.at(-1).date).toBe("2026-10-26");
    expect(body.days.every((d: { unfollows: number | null }) => d.unfollows !== null)).toBe(true);
    expect(body.series.at(-1)).toEqual({ date: "2026-10-26", value: 12480 });
    expect(body.velocity).toMatchObject({ accelerating: expect.any(Boolean) });
    expect(body.taps).toHaveProperty("EMAIL");
  });

  it("covers all 90 days: Instagram keeps account numbers that long", async () => {
    const { app } = setup();
    const total = vi.spyOn(DemoSource.prototype, "accountTotal");
    const { body } = await request(app).get("/api/analytics/growth?days=90").expect(200);
    expect(body.range).toBe(90);
    expect(body.days).toHaveLength(90);
    expect(body.days[0].date).toBe("2026-07-29");
    const reach = (await request(app).get("/api/analytics/reach?days=90").expect(200)).body;
    expect(reach.daily).toHaveLength(90);
    const [, , since, until] = total.mock.calls.find(([metric, breakdown]) => metric === "reach" && breakdown === "follow_type")!;
    expect((until.getTime() - since.getTime()) / DAY_MS).toBe(90);
  });

  it("asks Instagram for each day once and answers repeats from the cache", async () => {
    const { app } = setup();
    const total = vi.spyOn(DemoSource.prototype, "accountTotal");
    await request(app).get("/api/analytics/growth?days=7").expect(200);
    expect(total).toHaveBeenCalledTimes(8);
    await request(app).get("/api/analytics/growth?days=7").expect(200);
    expect(total).toHaveBeenCalledTimes(8);
  });

  it("asks about one whole day at a time and forgets the answers after 30 minutes", async () => {
    let at = now.getTime();
    const { app } = setup(() => new Date(at));
    const total = vi.spyOn(DemoSource.prototype, "accountTotal");
    await request(app).get("/api/analytics/growth?days=7").expect(200);
    const days = total.mock.calls.filter(([metric]) => metric === "follows_and_unfollows");
    expect(days.map(([, , since, until]) => until.getTime() - since.getTime())).toEqual(Array(7).fill(DAY_MS));
    at += 30 * 60_000 - 1;
    await request(app).get("/api/analytics/growth?days=7").expect(200);
    expect(total).toHaveBeenCalledTimes(8);
    at += 1;
    await request(app).get("/api/analytics/growth?days=7").expect(200);
    expect(total).toHaveBeenCalledTimes(16);
  });

  it("reads a day Instagram has no follows or unfollows for as zero", async () => {
    const { app } = setup();
    vi.spyOn(DemoSource.prototype, "accountTotal").mockResolvedValue({});
    const { body } = await request(app).get("/api/analytics/growth?days=7").expect(200);
    expect(body.days.every((d: { follows: number; unfollows: number }) => d.follows === 0 && d.unfollows === 0)).toBe(true);
  });

  it("keeps days Instagram has closed across a restart and asks only about the last week", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ig-analytics-"));
    const pluginDir = join(import.meta.dirname, "../vendor/instagram-agent");
    const open = () => createApp(createContext({ dataDir: dir, dbPath: join(dir, "db.sqlite"), pluginDir, voicePath: join(dir, "v.md"), claudeBin: "claude", now: () => now }));
    const total = vi.spyOn(DemoSource.prototype, "accountTotal");
    const first = (await request(open()).get("/api/analytics/growth?days=30").expect(200)).body;
    expect(total).toHaveBeenCalledTimes(31);
    total.mockClear();
    const again = (await request(open()).get("/api/analytics/growth?days=30").expect(200)).body;
    // 22 days ended more than eight days ago; 8 recent days and the taps are asked again.
    expect(total).toHaveBeenCalledTimes(9);
    expect(again.days).toEqual(first.days);
  });

  it("counts a day as closed exactly eight days after it ended", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ig-analytics-"));
    const midnight = new Date("2026-10-27T00:00:00Z");
    const pluginDir = join(import.meta.dirname, "../vendor/instagram-agent");
    const open = () => createApp(createContext({ dataDir: dir, dbPath: join(dir, "db.sqlite"), pluginDir, voicePath: join(dir, "v.md"), claudeBin: "claude", now: () => midnight }));
    const total = vi.spyOn(DemoSource.prototype, "accountTotal");
    await request(open()).get("/api/analytics/growth?days=30").expect(200);
    total.mockClear();
    await request(open()).get("/api/analytics/growth?days=30").expect(200);
    // The day that ended on 19 October, exactly eight days before, is kept with the 21 before it.
    expect(total).toHaveBeenCalledTimes(9);
  });

  it("asks again after a failure instead of caching it", async () => {
    const { app } = setup();
    const total = vi.spyOn(DemoSource.prototype, "accountTotal").mockRejectedValueOnce(new Error("busy"));
    expect((await request(app).get("/api/analytics/reach?days=7").expect(200)).body.split).toBeNull();
    expect((await request(app).get("/api/analytics/reach?days=7").expect(200)).body.split).toMatchObject({ followers: expect.any(Number) });
    // Split by followers twice (failed, then fresh); split by format once (cached).
    expect(total).toHaveBeenCalledTimes(3);
  });

  it("falls back to new follows only when Instagram refuses unfollows", async () => {
    const { app, ctx } = setup();
    ctx.store.recordFollowers("2026-10-26", 12470);
    vi.spyOn(DemoSource.prototype, "accountTotal").mockRejectedValue(new Error("needs 100 followers"));
    const { body } = await request(app).get("/api/analytics/growth?days=7").expect(200);
    expect(body.days).toHaveLength(7);
    expect(body.days.every((d: { follows: number; unfollows: number | null }) => d.unfollows === null && d.follows >= 0)).toBe(true);
    expect(body.velocity).toBeNull();
    expect(body.series).toEqual([{ date: "2026-10-26", value: 12470 }]);
    expect(body.taps).toBeNull();
  });

  it("shows nothing for growth when Instagram gives neither", async () => {
    const { app } = setup();
    vi.spyOn(DemoSource.prototype, "accountTotal").mockRejectedValue(new Error("x"));
    vi.spyOn(DemoSource.prototype, "accountDaily").mockRejectedValue(new Error("x"));
    expect((await request(app).get("/api/analytics/growth?days=7").expect(200)).body).toMatchObject({ days: [], series: [] });
  });

  it("splits reach by followers and by format, with daily reach", async () => {
    const { app } = setup();
    const { body } = await request(app).get("/api/analytics/reach?days=30").expect(200);
    expect(body.split.nonFollowerShare).toBeGreaterThan(0.5);
    expect(body.byType[0].type).toBe("REEL");
    expect(body.daily).toHaveLength(30);
  });

  it("lines up the audiences and says what stands out", async () => {
    const { app } = setup();
    const { body } = await request(app).get("/api/analytics/audience").expect(200);
    expect(body.age.map((r: { key: string }) => r.key)).toEqual(["13-17", "18-24", "25-34", "35-44", "45-54", "55-64", "65+"]);
    // Shares among people who gave a gender: the demo's 2% unknown is left out.
    expect(body.gender).toEqual([
      { key: "F", followers: 38 / 98, reached: 45 / 98, engaged: 55 / 98 },
      { key: "M", followers: 60 / 98, reached: 53 / 98, engaged: 43 / 98 },
    ]);
    expect(body.country).toHaveLength(6);
    expect(body.age[2]).toEqual({ key: "25-34", followers: 0.52, reached: 0.41, engaged: 0.44 });
    expect(body.city[0]).toMatchObject({ key: "Moscow, Moscow", followers: expect.any(Number), reached: expect.any(Number), engaged: expect.any(Number) });
    expect(body.takeaways.length).toBeGreaterThan(0);
  });

  it("leaves an audience empty when Instagram refuses it", async () => {
    const { app } = setup();
    const real = DemoSource.prototype.demographics;
    vi.spyOn(DemoSource.prototype, "demographics").mockImplementation(function (this: DemoSource, audience, key) {
      return audience === "engaged" ? Promise.reject(new Error("x")) : real.call(this, audience, key);
    });
    const { body } = await request(app).get("/api/analytics/audience").expect(200);
    expect(body.age[0]).toMatchObject({ engaged: null, followers: expect.any(Number) });
    expect(body.takeaways).toEqual([]);
  });

  it("ranks the period's posts with trial reels marked, and without them when asked", async () => {
    const { app } = setup();
    const { body } = await request(app).get("/api/analytics/content?days=14").expect(200);
    const from = now.getTime() - 14 * DAY_MS;
    expect(body.rows.length).toBeGreaterThan(2);
    expect(body.rows.every((r: { postedAt: string }) => Date.parse(r.postedAt) >= from)).toBe(true);
    expect(body.rows.find((r: { id: string }) => r.id === "demo-2")).toMatchObject({ trial: true });
    const without = (await request(app).get("/api/analytics/content?days=14&trials=0").expect(200)).body;
    expect(without.rows.map((r: { id: string }) => r.id)).not.toContain("demo-2");
    expect(without.rows).toHaveLength(body.rows.length - 2);
    expect((await request(app).get("/api/analytics/reels?trials=0").expect(200)).body.rows.every((r: { trial: boolean }) => !r.trial)).toBe(true);
    await request(app).get("/api/analytics/content?trials=yes").expect(400);
    for (const list of ["topEr", "topShares", "topSaves", "weakest"]) expect(body[list].length).toBeGreaterThan(0);
    const weakest = body.weakest.map((r: { er: number }) => r.er);
    expect(weakest).toEqual([...weakest].sort((a, b) => a - b));
    expect(weakest[0]).toBeLessThan(body.topEr[0].er);
  });

  it("sums up reels and static posts separately", async () => {
    const { app } = setup();
    const reels = (await request(app).get("/api/analytics/reels").expect(200)).body;
    expect(reels.rows.every((r: { surface: string }) => r.surface === "REELS")).toBe(true);
    expect(reels.summary.count).toBe(reels.rows.length);
    expect(reels.hooks[0].skipRate).toBeLessThanOrEqual(reels.hooks.at(-1).skipRate);
    expect(reels.rewatch[0].rewatch).toBeGreaterThanOrEqual(reels.rewatch.at(-1).rewatch);
    const posts = (await request(app).get("/api/analytics/posts").expect(200)).body;
    expect(posts.rows.every((r: { surface: string }) => r.surface === "FEED")).toBe(true);
    expect(posts.summary).toMatchObject({ count: posts.rows.length, followRate: expect.any(Number) });
    expect(posts.formats.map((f: { kind: string }) => f.kind)).toEqual(["CAROUSEL_ALBUM", "IMAGE"]);
    expect(posts.saves.length).toBeGreaterThan(0);
    expect(posts.converters.length).toBeGreaterThan(0);
  });

  it("scores publishing slots of the period", async () => {
    const { app } = setup();
    const { body } = await request(app).get("/api/analytics/timing?days=90").expect(200);
    expect(body.slots.length).toBeGreaterThan(0);
    expect(body.slots[0]).toMatchObject({ weekday: expect.any(Number), hour: expect.any(Number), score: expect.any(Number) });
  });
});

describe("GET /api/analytics/profile", () => {
  it("lines up reach, visits, follows and the link against the period before", async () => {
    const { app } = setup();
    const sums = vi.spyOn(DemoSource.prototype, "accountSum");
    const { body } = await request(app).get("/api/analytics/profile?days=7").expect(200);
    expect(body.steps.map((s: { key: string }) => s.key)).toEqual(["reach", "visits", "follows", "linkTaps"]);
    expect(body.current.visits).toBeGreaterThan(0);
    expect(body.previous.reach).toBeGreaterThan(0);
    expect(body.current.follows).toBeGreaterThan(0);
    // This week, then the week before it.
    const asked = sums.mock.calls.filter(([m]) => m === "profile_views").map(([, since, until]) => [since.toISOString().slice(0, 10), until.toISOString().slice(0, 10)]);
    expect(asked).toEqual([["2026-10-20", "2026-10-27"], ["2026-10-13", "2026-10-20"]]);
    expect(body.findings.length).toBeGreaterThan(0);
    expect(body.profile.username).toBe("demo.creator");
    expect(body.pinned).toHaveLength(3);
    expect(body.pinned[0].multiple).toBeGreaterThanOrEqual(body.pinned[2].multiple);
    expect(body.grid).toHaveLength(12);
    expect(body.grid[0]).toMatchObject({ id: "demo-1", permalink: expect.any(String), queued: false });
  });

  it("shows what the app will post next on top of the grid, latest first, and keeps trial reels and failures off it", async () => {
    const { app, ctx } = setup();
    const reel = (caption: string, trial: "MANUAL" | null = null) => ({ kind: "reel" as const, videoFile: "/x.mp4", caption, shareToFeed: true, trial });
    ctx.scheduler.schedule(reel("Sooner"), new Date("2026-10-28T18:00:00Z"));
    ctx.scheduler.schedule(reel("Later"), new Date("2026-10-30T18:00:00Z"));
    ctx.scheduler.schedule(reel("Trial", "MANUAL"), new Date("2026-10-29T18:00:00Z"));
    ctx.store.markFailed(ctx.scheduler.schedule(reel("Failed"), new Date("2026-10-29T18:00:00Z")), "refused");
    const { grid } = (await request(app).get("/api/analytics/profile").expect(200)).body;
    expect(grid.filter((g: { queued: boolean }) => g.queued).map((g: { caption: string }) => g.caption)).toEqual(["Later", "Sooner"]);
    expect(grid[2]).toMatchObject({ queued: false, id: "demo-1" });
  });

  it("keeps a post's zero multiple, and pins no trial reel", async () => {
    const { app } = setup();
    // demo-1 has no views; demo-2, a trial reel, has the most.
    vi.spyOn(DemoSource.prototype, "postInsights").mockImplementation(async (id: string) => ({ views: id === "demo-1" ? 0 : id === "demo-2" ? 1e6 : 1000 + id.length }));
    const { body } = await request(app).get("/api/analytics/profile").expect(200);
    expect(body.grid[0]).toMatchObject({ id: "demo-1", multiple: 0 });
    expect(body.pinned.map((r: { post: { id: string } }) => r.post.id)).not.toContain("demo-2");
  });

  it("reads follows and unfollows Instagram has no numbers for as zero", async () => {
    const { app } = setup();
    vi.spyOn(DemoSource.prototype, "accountTotal").mockResolvedValue({});
    expect((await request(app).get("/api/analytics/profile").expect(200)).body.current).toMatchObject({ follows: 0, unfollows: 0 });
  });

  it("counts a version of the profile from its first full day, zeros included", async () => {
    const { app, ctx } = setup();
    const me = await ctx.source().profile();
    ctx.store.recordProfile(me, new Date(now.getTime() - DAY_MS));
    vi.spyOn(DemoSource.prototype, "accountSum").mockResolvedValue(0);
    vi.spyOn(DemoSource.prototype, "accountTotal").mockResolvedValue({});
    const { body } = await request(app).get("/api/analytics/profile").expect(200);
    expect(body.versions[0]).toMatchObject({ days: 1, visits: 0, follows: 0 });
  });

  it("takes at most 30 days, the most Instagram totals at once", async () => {
    const { app } = setup();
    const sums = vi.spyOn(DemoSource.prototype, "accountSum");
    expect((await request(app).get("/api/analytics/profile?days=90").expect(200)).body.range).toBe(90);
    const [, since, until] = sums.mock.calls[0]!;
    expect((until.getTime() - since.getTime()) / DAY_MS).toBe(30);
  });

  it("leaves out a number Instagram refuses", async () => {
    const { app } = setup();
    vi.spyOn(DemoSource.prototype, "accountSum").mockRejectedValue(new Error("no"));
    vi.spyOn(DemoSource.prototype, "accountTotal").mockRejectedValue(new Error("no"));
    const { body } = await request(app).get("/api/analytics/profile").expect(200);
    expect(body.current).toEqual({ reach: null, visits: null, follows: null, unfollows: null, linkTaps: null });
    expect(body.findings).toEqual([]);
  });

  it("keeps the versions of a live profile and what each brought", async () => {
    const { app, ctx } = setup();
    (ctx.source() as { live: boolean }).live = true;
    const me = await ctx.source().profile();
    ctx.store.recordProfile({ name: me.name, biography: "Старая шапка", website: me.website }, new Date(now.getTime() - 10 * DAY_MS));
    await request(app).get("/api/analytics/profile").expect(200);
    const { body } = await request(app).get("/api/analytics/profile").expect(200);
    expect(ctx.store.profileVersions()).toHaveLength(2);
    expect(body.versions[0]).toMatchObject({ biography: "Старая шапка", days: 10, visits: expect.any(Number), follows: expect.any(Number) });
    // The current version is not a day old: nothing to count yet.
    expect(body.versions[1]).toEqual({ name: "Демо-аккаунт", biography: me.biography, website: "https://example.com", since: now.toISOString(), days: 0, visits: null, follows: null });
  });

  it("does not keep the demo's profile", async () => {
    const { app, ctx } = setup();
    await request(app).get("/api/analytics/profile").expect(200);
    expect(ctx.store.profileVersions()).toEqual([]);
  });
});
