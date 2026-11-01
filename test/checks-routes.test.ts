import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DemoSource } from "../src/instagram/demo.ts";
import { createApp } from "../src/server/app.ts";
import { createContext } from "../src/server/context.ts";

const now = new Date("2026-10-27T12:00:00Z");

afterEach(() => vi.restoreAllMocks());

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "ig-checks-"));
  const ctx = createContext({ dataDir: dir, dbPath: ":memory:", pluginDir: join(import.meta.dirname, "../vendor/instagram-agent"), voicePath: join(dir, "voice.md"), claudeBin: "claude", now: () => now });
  return { app: createApp(ctx), ctx };
}

const check = (app: ReturnType<typeof setup>["app"], body: object) => request(app).post("/api/checks").send(body);

describe("checks before the queue", () => {
  it("checks a post against the account's posts", async () => {
    const { app } = setup();
    // demo-1, a reel from the day before, opens with this line; demo-7 too.
    const res = await check(app, { caption: "3 ошибки в первом кадре рилса", kind: "reel", trial: false, dueAt: "2026-10-26T18:00:00Z" }).expect(200);
    expect(res.body.warnings.map((w: { code: string }) => w.code)).toEqual(["same-day", "repeat-hook"]);
    expect(res.body.warnings[0].message).toContain("уже вышел");
    const fresh = await check(app, { caption: "Новая первая строка про свет", kind: "reel", trial: false, dueAt: "2026-10-28T18:00:00Z" }).expect(200);
    expect(fresh.body.warnings).toEqual([]);
  });

  it("counts what waits in the queue, and a photo is not a reel", async () => {
    const { app, ctx } = setup();
    const id = ctx.scheduler.schedule({ kind: "reel", videoFile: "/x.mp4", caption: "Stromboli at night", shareToFeed: true, trial: null }, new Date("2026-10-29T18:00:00Z"));
    const res = await check(app, { caption: "Something else", kind: "reel", trial: true, dueAt: "2026-10-29T09:00:00Z" }).expect(200);
    expect(res.body.warnings[0].message).toContain("стоит в очереди");
    expect((await check(app, { caption: "Something else", kind: "image", trial: false, dueAt: "2026-10-29T09:00:00Z" })).body.warnings).toEqual([]);
    // A post that failed to go out does not take the day.
    const failed = ctx.scheduler.schedule({ kind: "reel", videoFile: "/y.mp4", caption: "Lipari", shareToFeed: true, trial: null }, new Date("2026-10-30T18:00:00Z"));
    ctx.store.markFailed(failed, "refused");
    expect((await check(app, { caption: "Something else", kind: "reel", trial: false, dueAt: "2026-10-30T09:00:00Z" })).body.warnings).toEqual([]);
    // A queued post does not clash with itself.
    expect((await check(app, { caption: "Stromboli at night", kind: "reel", trial: false, dueAt: "2026-10-29T18:00:00Z", except: id })).body.warnings).toEqual([]);
  });

  it("checks without a time when the time is not known yet", async () => {
    const { app } = setup();
    const res = await check(app, { caption: "3 ошибки в первом кадре рилса", kind: "reel", trial: true }).expect(200);
    expect(res.body.warnings.map((w: { code: string }) => w.code)).toEqual(["repeat-hook"]);
  });

  it("refuses a request it cannot read", async () => {
    const { app } = setup();
    await check(app, { caption: 5, kind: "reel" }).expect(400);
    await check(app, { caption: "x", kind: "story", trial: false }).expect(400);
  });

  it("shows the warnings of each queued trial reel and of the slots", async () => {
    const { app, ctx } = setup();
    for (const f of ["a.mp4", "b.mp4"]) writeFileSync(join(ctx.uploadsDir, f), "video");
    await request(app).put("/api/trials/slots").send({ times: ["16:00", "17:00"], timeZone: "UTC" }).expect(200);
    await request(app).post("/api/trials").send({ graduation: "MANUAL", items: [{ videoFile: "a.mp4", caption: "Первая новая строка" }, { videoFile: "b.mp4", caption: "Вторая новая строка" }] }).expect(200);
    const res = await request(app).get("/api/trials").expect(200);
    expect(res.body.slotWarning).toContain("2 слота в день");
    // Two slots a day put both on one day: each warns about the other.
    expect(res.body.queue.map((q: { warnings: { code: string }[] }) => q.warnings.map((w) => w.code))).toEqual([["same-day"], ["same-day"]]);
    await request(app).put("/api/trials/slots").send({ times: ["18:00"], timeZone: "UTC" }).expect(200);
    expect((await request(app).get("/api/trials").expect(200)).body.slotWarning).toBeNull();
  });

  it("lets safari go out as a trial reel without a warning", async () => {
    const { app, ctx } = setup();
    writeFileSync(join(ctx.uploadsDir, "lions.mp4"), "video");
    await request(app).post("/api/trials").send({ graduation: "MANUAL", items: [{ videoFile: "lions.mp4", caption: "A whole lion pride, a few metres away" }] }).expect(200);
    expect((await request(app).get("/api/trials").expect(200)).body.queue[0].warnings).toEqual([]);
  });
});

describe("follow-ups of a hit", () => {
  it("names the fresh reel that took off, its deadline and the first free day", async () => {
    const { app } = setup();
    // demo-1 went out yesterday at 09:00; here it beats the rest a hundred times.
    vi.spyOn(DemoSource.prototype, "postInsights").mockImplementation(async (id: string) => ({ views: id === "demo-1" ? 100_000 : 1000 }));
    const { body } = await request(app).get("/api/followups").expect(200);
    expect(body.hits).toHaveLength(1);
    expect(body.hits[0]).toMatchObject({ post: { id: "demo-1" }, multiple: 100, views: 100_000, deadline: "2026-10-28T09:00:00.000Z", freeDay: "2026-10-27T00:00:00.000Z" });
  });

  it("has nothing when no fresh reel beat the norm three times", async () => {
    const { app } = setup();
    vi.spyOn(DemoSource.prototype, "postInsights").mockResolvedValue({ views: 1000 });
    expect((await request(app).get("/api/followups").expect(200)).body).toEqual({ hits: [] });
  });
});
