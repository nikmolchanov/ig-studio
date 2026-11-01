import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DemoSource } from "../src/instagram/demo.ts";
import { InstagramError } from "../src/instagram/graph.ts";
import { createApp } from "../src/server/app.ts";
import { createContext } from "../src/server/context.ts";

const now = new Date("2026-10-27T12:00:00Z");

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "ig-insight-"));
  const ctx = createContext({ dataDir: dir, dbPath: ":memory:", pluginDir: join(import.meta.dirname, "../vendor/instagram-agent"), voicePath: join(dir, "voice.md"), claudeBin: "claude", now: () => now });
  return { app: createApp(ctx), ctx };
}

afterEach(() => vi.restoreAllMocks());

describe("hashtags tab", () => {
  it("lines up the period's hashtags and how many tags posts carry", async () => {
    const { app } = setup();
    const original = DemoSource.prototype.posts;
    vi.spyOn(DemoSource.prototype, "posts").mockImplementation(async function (this: DemoSource, limit: number) {
      const base = await original.call(this, limit);
      return base.map((p, i) => ({ ...p, caption: `${p.caption}\n#reels${i % 2 ? " #drone" : ""}` }));
    });
    const { body } = await request(app).get("/api/analytics/hashtags?days=30").expect(200);
    expect(body.tags.map((t: { tag: string }) => t.tag).sort()).toEqual(["drone", "reels"]);
    expect(body.tags.find((t: { tag: string }) => t.tag === "reels").posts).toBe(15);
    expect(body.bands.map((b: { band: string }) => b.band)).toEqual(["0", "1–5", "6–10", "11+"]);
  });
});

describe("ROI tab and the ledger", () => {
  it("weighs what was entered against what Instagram counted", async () => {
    const { app } = setup();
    await request(app).post("/api/ledger").send({ date: "2026-10-10", kind: "expense", category: "Подписки и сервисы", amount: 49 }).expect(200);
    await request(app).post("/api/ledger").send({ date: "2026-10-27", kind: "income", category: "Коллаб или реклама", amount: 98, note: "Салина", postId: "demo-1" }).expect(200);
    await request(app).post("/api/ledger").send({ date: "2026-09-01", kind: "expense", category: "Техника", amount: 900 }).expect(200);
    const { body } = await request(app).get("/api/analytics/roi?days=30").expect(200);
    expect(body.roi).toMatchObject({ spend: 49, income: 98, net: 49, roi: 1 });
    expect(body.results.views).toBeGreaterThan(0);
    expect(body.roi.costPerFollower).toBeCloseTo(49 / body.results.follows);
    expect(body.currency).toBe("€");
    expect(body.categories.expense).toContain("Поездки и съёмка");
  });

  it("takes a currency, deletes an entry and refuses what it cannot read", async () => {
    const { app, ctx } = setup();
    const added = (await request(app).post("/api/ledger").send({ date: "2026-10-10", kind: "expense", category: "Техника", amount: 10 }).expect(200)).body;
    expect(added).toEqual({ ok: true, id: expect.any(Number) });
    const { id } = added;
    expect((await request(app).put("/api/ledger/currency").send({ currency: "zł" }).expect(200)).body).toEqual({ ok: true });
    expect((await request(app).get("/api/analytics/roi").expect(200)).body.currency).toBe("zł");
    expect((await request(app).delete(`/api/ledger/${id}`).expect(200)).body).toEqual({ ok: true });
    await request(app).delete(`/api/ledger/${id}`).expect(400);
    expect(ctx.store.ledger()).toEqual([]);
    await request(app).post("/api/ledger").send({ date: "10.10.2026", kind: "expense", category: "Техника", amount: 10 }).expect(400);
    await request(app).post("/api/ledger").send({ date: "2026-10-10", kind: "expense", category: "Техника", amount: 0 }).expect(400);
    await request(app).post("/api/ledger").send({ date: "2026-10-10", kind: "gift", category: "Техника", amount: 5 }).expect(400);
    await request(app).post("/api/ledger").send({ date: "2026-10-10", kind: "income", category: "", amount: 5 }).expect(400);
    await request(app).put("/api/ledger/currency").send({ currency: "" }).expect(400);
  });

  it("counts nothing for a number Instagram refuses", async () => {
    const { app } = setup();
    vi.spyOn(DemoSource.prototype, "accountSum").mockRejectedValue(new Error("no"));
    const { body } = await request(app).get("/api/analytics/roi").expect(200);
    expect(body.results).toMatchObject({ views: null, reach: null, visits: null });
  });
});

describe("one post up close", () => {
  it("sets the post against the norm, places it, and shows its money", async () => {
    const { app, ctx } = setup();
    ctx.store.addEntry({ date: "2026-10-26", kind: "expense", category: "Реклама и продвижение", amount: 20, note: "", postId: "demo-1" });
    ctx.store.recordViews("demo-1", new Date("2026-10-26T15:00:00Z"), 600);
    const { body } = await request(app).get("/api/analytics/post/demo-1").expect(200);
    expect(body.post.id).toBe("demo-1");
    expect(body.comparisons[0]).toMatchObject({ key: "views", label: "Просмотры", value: expect.any(Number), norm: expect.any(Number) });
    expect(body.rank.of).toBe(24);
    expect(body.curve[0]).toMatchObject({ hours: 1, views: 100 });
    expect(body.hashtags).toEqual([]);
    expect(body.roi).toMatchObject({ spend: 20, income: 0 });
    expect(body.currency).toBe("€");
  });

  it("refuses a post it does not have", async () => {
    const { app } = setup();
    await request(app).get("/api/analytics/post/nope").expect(400);
  });
});

describe("one inbox", () => {
  it("puts comments and Direct together, newest first", async () => {
    const { app } = setup();
    const { body } = await request(app).get("/api/inbox").expect(200);
    expect(body.directError).toBeNull();
    const kinds = new Set(body.items.map((i: { kind: string }) => i.kind));
    expect(kinds).toEqual(new Set(["comment", "dm"]));
    const dates = body.items.map((i: { at: string }) => i.at);
    expect(dates).toEqual([...dates].sort().reverse());
    const anna = body.items.find((i: { author: string; kind: string }) => i.kind === "dm" && i.author === "anna.creates");
    expect(anna).toMatchObject({ answered: false, userId: "demo-user-anna.creates" });
    expect(body.items.find((i: { author: string; kind: string }) => i.author === "max_films" && i.kind === "dm").replyUntil).toBeNull();
    const recent = (await request(app).get("/api/comments/recent").expect(200)).body.map((c: { comment: { postedAt: string } }) => c.comment.postedAt);
    expect(recent.length).toBeGreaterThan(1);
    expect(recent).toEqual([...recent].sort().reverse());
  });

  it("says why Direct is missing, and keeps the comments", async () => {
    const { app } = setup();
    vi.spyOn(DemoSource.prototype, "conversations").mockRejectedValue(new InstagramError("Application does not have permission for this action", 10));
    const { body } = await request(app).get("/api/inbox").expect(200);
    expect(body.directError).toContain("Войдите через Instagram заново");
    expect(body.items.every((i: { kind: string }) => i.kind === "comment")).toBe(true);
    vi.spyOn(DemoSource.prototype, "conversations").mockRejectedValue(new Error("network down"));
    expect((await request(app).get("/api/inbox").expect(200)).body.directError).toBe("network down");
    // Another refusal from Instagram is shown as it came.
    vi.spyOn(DemoSource.prototype, "conversations").mockRejectedValue(new InstagramError("Too many calls", 4));
    expect((await request(app).get("/api/inbox").expect(200)).body.directError).toBe("Too many calls");
  });

  it("answers in Direct only when asked, with text", async () => {
    const { app } = setup();
    const sent = vi.spyOn(DemoSource.prototype, "sendMessage");
    await request(app).post("/api/inbox/dm/demo-user-anna.creates").send({ text: "  " }).expect(400);
    expect(sent).not.toHaveBeenCalled();
    expect((await request(app).post("/api/inbox/dm/demo-user-anna.creates").send({ text: "Подходит!" }).expect(200)).body).toEqual({ ok: true });
    expect(sent).toHaveBeenCalledWith("demo-user-anna.creates", "Подходит!");
  });
});
