import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import request from "supertest";
import { describe, expect, it } from "vitest";
import type { Spawn } from "../src/ai/runner.ts";
import type { ShareFile } from "../src/media/publiclink.ts";
import { createContext } from "../src/server/context.ts";
import { createApp } from "../src/server/app.ts";
import { DemoSource } from "../src/instagram/demo.ts";
import { parseSkillMeta } from "../src/server/skills.ts";

const now = new Date("2026-10-27T12:00:00Z");

const silentSpawn: Spawn = (_bin, args) => {
  spawnedArgs.push(args);
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
  setImmediate(() => {
    child.stdout.end(
      ['{"type":"system","subtype":"init","session_id":"s1"}', '{"type":"result","is_error":false,"result":"Готово"}'].join("\n") + "\n",
    );
    child.stderr.end();
    setImmediate(() => child.emit("close", 0));
  });
  return child;
};

const spawnedArgs: string[][] = [];

function setup(fetch?: typeof globalThis.fetch, share?: ShareFile) {
  const dir = mkdtempSync(join(tmpdir(), "ig-studio-"));
  const ctx = createContext({
    ...(fetch ? { fetch } : {}),
    ...(share ? { share } : {}),
    dataDir: dir,
    dbPath: ":memory:",
    pluginDir: join(import.meta.dirname, "../vendor/instagram-agent"),
    voicePath: join(dir, "voice.md"),
    claudeBin: "claude",
    now: () => now,
    spawn: silentSpawn,
  });
  return { app: createApp(ctx), ctx, dir };
}

describe("status and settings", () => {
  it("runs in demo mode without a token", async () => {
    const { app } = setup();
    const res = await request(app).get("/api/status").expect(200);
    expect(res.body).toMatchObject({ live: false, username: "demo.creator" });
  });

  it("stores a token but never sends it back", async () => {
    const { app, ctx } = setup();
    expect((await request(app).put("/api/settings").send({ token: "SECRET", language: "English" }).expect(200)).body).toEqual({ ok: true });
    const res = await request(app).get("/api/settings").expect(200);
    expect(res.body).toMatchObject({ hasToken: true, language: "English" });
    expect(JSON.stringify(res.body)).not.toContain("SECRET");
    expect(ctx.source().live).toBe(true);
  });

  it("rejects settings of the wrong type", async () => {
    const { app } = setup();
    const res = await request(app).put("/api/settings").send({ token: 5 }).expect(400);
    expect(res.body.error).toBeTruthy();
  });
});

describe("token refresh", () => {
  const refreshed = (async () => new Response(JSON.stringify({ access_token: "NEW", expires_in: 5184000 }))) as typeof globalThis.fetch;

  it("does nothing without a token or with a token younger than a week", async () => {
    const { ctx } = setup(refreshed);
    expect(await ctx.refreshTokenIfOld()).toBe(false);
    ctx.store.setSetting("token", "OLD");
    ctx.store.setSetting("tokenUpdatedAt", "2026-10-25T12:00:00Z");
    expect(await ctx.refreshTokenIfOld()).toBe(false);
    expect(ctx.store.getSetting("token")).toBe("OLD");
  });

  it("refreshes a token older than a week, or one with no update time", async () => {
    const { ctx } = setup(refreshed);
    ctx.store.setSetting("token", "OLD");
    expect(await ctx.refreshTokenIfOld()).toBe(true);
    expect(ctx.store.getSetting("token")).toBe("NEW");
    expect(ctx.store.getSetting("tokenUpdatedAt")).toBe(now.toISOString());
    ctx.store.setSetting("tokenUpdatedAt", "2026-10-20T12:00:00Z"); // exactly a week
    expect(await ctx.refreshTokenIfOld()).toBe(true);
  });
});

describe("live account errors", () => {
  const instagram = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as typeof globalThis.fetch;

  it("reports an invalid token in the status and as a 502 on data routes", async () => {
    const { app } = setup(instagram({ error: { message: "Invalid OAuth access token", code: 190 } }, 400));
    await request(app).put("/api/settings").send({ token: "BAD" }).expect(200);
    expect((await request(app).get("/api/status")).body).toMatchObject({ live: true, username: null, error: "Invalid OAuth access token" });
    const res = await request(app).get("/api/posts").expect(502);
    expect(res.body.error).toBe("Invalid OAuth access token");
  });

  it("refreshes the token and stores the new one", async () => {
    const { app, ctx } = setup(instagram({ access_token: "NEW", expires_in: 5184000 }));
    await request(app).post("/api/settings/refresh-token").expect(400);
    await request(app).put("/api/settings").send({ token: "OLD" }).expect(200);
    expect((await request(app).post("/api/settings/refresh-token").expect(200)).body).toEqual({ ok: true, expiresInSeconds: 5184000 });
    expect(ctx.store.getSetting("token")).toBe("NEW");
  });
});

describe("account data", () => {
  it("returns an overview with ranked posts and best times, and keeps the demo's followers out of the history", async () => {
    const { app, ctx } = setup();
    const res = await request(app).get("/api/overview").expect(200);
    expect(res.body.profile.username).toBe("demo.creator");
    expect(res.body.topPosts.length).toBeGreaterThan(0);
    expect(res.body.topPosts[0].multiple).toBeGreaterThanOrEqual(res.body.topPosts.at(-1).multiple);
    expect(res.body.topPosts).toHaveLength(6);
    expect(res.body.bestTimes).toHaveLength(8);
    expect(res.body.followersDaily).toHaveLength(30);
    expect(ctx.store.followerHistory()).toEqual([]);
  });

  it("records today's follower count of a live account", async () => {
    const answers: Record<string, unknown> = {
      "/v23.0/me": { user_id: "1784", username: "nikita", name: "Nikita", account_type: "MEDIA_CREATOR", followers_count: 3322, follows_count: 186, media_count: 331 },
      "/v23.0/me/media": { data: [] },
      "/v23.0/me/insights": { data: [] },
    };
    const live = (async (input: string | URL) => new Response(JSON.stringify(answers[new URL(String(input)).pathname] ?? {}))) as typeof fetch;
    const { app, ctx } = setup(live);
    ctx.store.setSetting("token", "TOKEN");
    await request(app).get("/api/overview").expect(200);
    expect(ctx.store.followerHistory()).toEqual([{ date: "2026-10-27", value: 3322 }]);
  });

  it("lists posts newest first with their insights", async () => {
    const { app } = setup();
    const res = await request(app).get("/api/posts?limit=5").expect(200);
    expect(res.body).toHaveLength(5);
    expect(res.body[0].post.id).toBe("demo-1");
    expect(res.body[0].insights.reach).toBeGreaterThan(0);
    expect(res.body.map((r: { rank: number }) => r.rank).sort((a: number, b: number) => a - b)).toEqual([1, 2, 3, 4, 5]);
    await request(app).get("/api/posts?limit=0").expect(400);
  });

  it("replies to a comment and hides another", async () => {
    const { app } = setup();
    const comments = (await request(app).get("/api/posts/demo-1/comments").expect(200)).body;
    await request(app).post(`/api/comments/${comments[0].id}/reply`).send({ text: "Спасибо!" }).expect(200);
    expect((await request(app).post(`/api/comments/${comments[1].id}/hide`).send({ hidden: true }).expect(200)).body).toEqual({ ok: true });
    const after = (await request(app).get("/api/posts/demo-1/comments").expect(200)).body;
    expect(after[0].replies.at(-1).text).toBe("Спасибо!");
    expect(after[1].hidden).toBe(true);
  });

  it("refuses an empty reply", async () => {
    const { app } = setup();
    await request(app).post("/api/comments/x/reply").send({ text: "  " }).expect(400);
  });

  it("lists recent comments across posts, newest first", async () => {
    const { app } = setup();
    const res = await request(app).get("/api/comments/recent").expect(200);
    expect(res.body.length).toBeGreaterThan(3);
    expect(res.body[0].comment.postedAt >= res.body[1].comment.postedAt).toBe(true);
    expect(res.body[0].post.id).toBeTruthy();
  });
});

describe("publishing", () => {
  it("publishes an image now", async () => {
    const { app } = setup();
    const res = await request(app)
      .post("/api/publish")
      .send({ request: { kind: "image", imageUrl: "https://x/y.jpg", caption: "hi" } })
      .expect(200);
    expect(res.body.state.status).toBe("published");
  });

  it("schedules a post for later and lets it be cancelled", async () => {
    const { app } = setup();
    const res = await request(app)
      .post("/api/publish")
      .send({ request: { kind: "image", imageUrl: "https://x/y.jpg", caption: "" }, dueAt: "2026-11-01T10:00:00Z" })
      .expect(200);
    expect(res.body.state.status).toBe("scheduled");
    expect((await request(app).get("/api/schedule")).body).toHaveLength(1);
    expect((await request(app).delete(`/api/schedule/${res.body.id}`).expect(200)).body).toEqual({ ok: true });
    await request(app).delete(`/api/schedule/${res.body.id}`).expect(400);
    expect((await request(app).get("/api/schedule")).body).toHaveLength(0);
  });

  it("uploads a video and publishes it as a reel from the uploads folder", async () => {
    const { app } = setup();
    const up = await request(app).post("/api/uploads").attach("file", Buffer.from("fake"), "clip.mp4").expect(200);
    expect(up.body.name).toMatch(/^[0-9a-f]{8}-clip\.mp4$/);
    expect(up.body.publicUrl).toBeNull();
    const res = await request(app)
      .post("/api/publish")
      .send({ request: { kind: "reel", videoFile: up.body.name, caption: "", shareToFeed: true } })
      .expect(200);
    expect(res.body.request.videoFile).toContain("uploads");
    expect(res.body.state.status).toBe("published");
  });

  it("PUB-03 gives Instagram a one-time public link to the uploaded reel on a live account", async () => {
    const created: URLSearchParams[] = [];
    const fetch = (async (input: string | URL, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/me/media")) return created.push(new URLSearchParams(String(init?.body))), Response.json({ id: "c1" });
      if (path.endsWith("/c1")) return Response.json({ status_code: "FINISHED" });
      if (path.endsWith("/me/media_publish")) return Response.json({ id: "m1" });
      return Response.json({ error: { message: `unexpected ${path}` } }, { status: 400 });
    }) as typeof globalThis.fetch;
    const shared: string[] = [];
    let closed = 0;
    const share: ShareFile = async (file) => (shared.push(file), { url: "https://pub.test/one.mp4", close: async () => void closed++ });
    const { app } = setup(fetch, share);
    await request(app).put("/api/settings").send({ token: "SECRET" }).expect(200);
    const up = await request(app).post("/api/uploads").attach("file", Buffer.from("fake"), "clip.mp4").expect(200);
    const res = await request(app)
      .post("/api/publish")
      .send({ request: { kind: "reel", videoFile: up.body.name, caption: "", shareToFeed: true } })
      .expect(200);
    expect(res.body.state).toMatchObject({ status: "published", mediaId: "m1" });
    expect(shared).toHaveLength(1);
    expect(shared[0]).toMatch(/uploads\/[0-9a-f]{8}-clip\.mp4$/);
    expect(created[0]!.get("video_url")).toBe("https://pub.test/one.mp4");
    expect(closed).toBe(1);
  });

  it("rejects a reel file outside the uploads folder, a missing upload, and a malformed request", async () => {
    const { app, dir } = setup();
    writeFileSync(join(dir, "outside.mp4"), "x");
    await request(app)
      .post("/api/publish")
      .send({ request: { kind: "reel", videoFile: "../outside.mp4", caption: "", shareToFeed: true } })
      .expect(400);
    await request(app)
      .post("/api/publish")
      .send({ request: { kind: "reel", videoFile: "missing.mp4", caption: "", shareToFeed: true } })
      .expect(400);
    await request(app)
      .post("/api/publish")
      .send({ request: { kind: "reel", videoFile: "../../etc/passwd", caption: "", shareToFeed: true } })
      .expect(400);
    await request(app).post("/api/publish").send({ request: { kind: "image" } }).expect(400);
  });
});

describe("cover and co-authors", () => {
  it("keeps a reel's cover frame and co-authors in the queue", async () => {
    const { app } = setup();
    const up = await request(app).post("/api/uploads").attach("file", Buffer.from("fake"), "clip.mp4").expect(200);
    const res = await request(app)
      .post("/api/publish")
      .send({ request: { kind: "reel", videoFile: up.body.name, caption: "", shareToFeed: true, coverMs: 1500, collaborators: ["visit.salina"] }, dueAt: "2026-11-01T10:00:00Z" })
      .expect(200);
    expect(res.body.request).toMatchObject({ coverMs: 1500, collaborators: ["visit.salina"] });
    expect((await request(app).get("/api/schedule")).body[0].request).toMatchObject({ coverMs: 1500, collaborators: ["visit.salina"] });
  });

  it("refuses more than three co-authors, a name Instagram would not take, and co-authors on a trial reel", async () => {
    const { app } = setup();
    const up = await request(app).post("/api/uploads").attach("file", Buffer.from("fake"), "clip.mp4").expect(200);
    const reel = { kind: "reel", videoFile: up.body.name, caption: "", shareToFeed: true };
    await request(app).post("/api/publish").send({ request: { ...reel, collaborators: ["a", "b", "c", "d"] } }).expect(400);
    await request(app).post("/api/publish").send({ request: { ...reel, collaborators: ["not a name"] } }).expect(400);
    await request(app).post("/api/publish").send({ request: { ...reel, collaborators: ["@visit.salina"] } }).expect(400);
    await request(app).post("/api/publish").send({ request: { ...reel, coverMs: -1 } }).expect(400);
    const trial = await request(app).post("/api/publish").send({ request: { ...reel, trial: "MANUAL", collaborators: ["visit.salina"] } }).expect(400);
    expect(trial.body.error).toContain("соавтор");
  });
});

describe("skills, AI and voice", () => {
  it("lists the 13 instagram-agent skills with descriptions", async () => {
    const { app } = setup();
    const res = await request(app).get("/api/skills").expect(200);
    expect(res.body).toHaveLength(13);
    expect(res.body.find((s: { id: string }) => s.id === "ig-caption").description).toMatch(/caption/i);
  });

  it("streams a skill run and stores it", async () => {
    const { app } = setup();
    const res = await request(app).post("/api/ai/runs").send({ skill: "ig-caption", request: "Рилс", includeAccount: true }).expect(200);
    expect(res.text).toContain("event: session");
    expect(res.text).toContain("event: done");
    const runs = (await request(app).get("/api/ai/runs").expect(200)).body;
    expect(runs[0].turns.at(-1).text).toBe("Готово");
    await request(app).post(`/api/ai/runs/${runs[0].id}/messages`).send({ message: "короче" }).expect(200);
    expect((await request(app).get(`/api/ai/runs/${runs[0].id}`)).body.turns).toHaveLength(4);
  });

  it("passes the chosen post's comments to the skill as untrusted data", async () => {
    const { app } = setup();
    await request(app).post("/api/ai/runs").send({ skill: "ig-reply", request: "Ответы", postId: "demo-1" }).expect(200);
    const prompt = spawnedArgs.at(-1)![1]!;
    expect(prompt).toContain("/instagram-agent:ig-reply");
    expect(prompt).toContain('"id": "demo-1-c1"');
    expect(prompt).toContain('"untrusted": true');
    expect(prompt).not.toContain("## Account");
    expect(prompt).toContain('Comments under my post: "3 ошибки в первом кадре рилса"');
  });

  it("rejects an empty follow-up and a follow-up to an unknown run, and retrying a post that did not fail", async () => {
    const { app } = setup();
    await request(app).post("/api/ai/runs").send({ skill: "ig-reel", request: "x" }).expect(200);
    const [run] = (await request(app).get("/api/ai/runs")).body;
    await request(app).post(`/api/ai/runs/${run.id}/messages`).send({ message: " " }).expect(400);
    await request(app).post("/api/ai/runs/nope/messages").send({ message: "x" }).expect(400);
    await request(app).get("/api/ai/runs/nope").expect(400);
    await request(app).post("/api/schedule/999/retry").expect(400);
  });

  it("runs ig-reply for a post it cannot find with an empty caption", async () => {
    const { app } = setup();
    await request(app).post("/api/ai/runs").send({ skill: "ig-reply", request: "x", postId: "gone" }).expect(200);
    expect(spawnedArgs.at(-1)![1]).toContain('Comments under my post: ""');
  });

  it("rejects an unknown skill", async () => {
    const { app } = setup();
    await request(app).post("/api/ai/runs").send({ skill: "ig-hack", request: "x" }).expect(400);
  });

  it("serves the voice template until the user saves their own", async () => {
    const { app, ctx } = setup();
    const first = await request(app).get("/api/voice").expect(200);
    expect(first.body).toMatchObject({ exists: false });
    expect(first.body.content).toContain("voice.md");
    expect(first.body.fields.length).toBeGreaterThan(10);
    expect(first.body.fields.every((f: { filled: boolean }) => !f.filled)).toBe(true);
    const mine = "# Я\n\n## Who I am\n\n- **Name:** Никита\n- **Handle:**\n";
    expect((await request(app).put("/api/voice").send({ content: mine }).expect(200)).body).toEqual({
      ok: true,
      fields: [
        { section: "Who I am", label: "Name", line: 5, filled: true },
        { section: "Who I am", label: "Handle", line: 6, filled: false },
      ],
    });
    expect(readFileSync(ctx.config.voicePath, "utf8")).toBe(mine);
    expect((await request(app).get("/api/voice")).body).toMatchObject({ exists: true, content: mine, fields: [{ label: "Name" }, { label: "Handle" }] });
  });
});

describe("parseSkillMeta", () => {
  it("reads a folded description from the frontmatter", () => {
    const text = "---\nname: ig-x\ndescription: >-\n  First line\n  second line.\n---\n# body";
    expect(parseSkillMeta(text)).toEqual({ name: "ig-x", description: "First line second line." });
  });
  it("reads a one-line description", () => {
    expect(parseSkillMeta("---\ndescription: Short one.\nname: ig-y\n---\n")).toEqual({ name: "ig-y", description: "Short one." });
  });
  it("leaves the name empty when the frontmatter has none", () => {
    expect(parseSkillMeta("---\ndescription: Short one.\n---\n")).toEqual({ name: "", description: "Short one." });
  });
  it("returns an empty name when the frontmatter has none", () => {
    expect(parseSkillMeta("---\ndescription: d\n---\n")).toEqual({ name: "", description: "d" });
  });
  it("returns empty fields when there is no frontmatter", () => {
    expect(parseSkillMeta("# just a heading")).toEqual({ name: "", description: "" });
  });
});

describe("virality", () => {
  it("scores the demo account's posts, finds its topics and writes a niche request", async () => {
    const { app } = setup();
    const { body } = await request(app).get("/api/virality").expect(200);
    expect(body.live).toBe(false);
    expect(body.report.posts).toHaveLength(36);
    expect(body.report.posts[0].score).toBeGreaterThanOrEqual(body.report.posts.at(-1).score);
    expect(body.report.normals.REELS).toBeGreaterThan(0);
    expect(body.report.topics.some((t: { label: string }) => t.label.split(" · ").includes("монтаж"))).toBe(true);
    expect(body.brief).toContain("Найди, что вирусится в моей нише");
    expect(body.brief).toContain("Учу снимать рилсы на телефон");
  });

  it("uses recorded view snapshots for the pace of a young post", async () => {
    const { app, ctx } = setup();
    const posts = await ctx.source().posts(36);
    const young = posts[0]!; // a day old
    for (const p of posts.slice(1, 4)) {
      ctx.store.recordViews(p.id, new Date(p.postedAt.getTime() + 24 * 3_600_000), 100);
      ctx.store.recordViews(p.id, new Date(p.postedAt.getTime() + 72 * 3_600_000), 300);
    }
    ctx.store.recordViews(young.id, now, 50);
    const { body } = await request(app).get("/api/virality").expect(200);
    const row = body.report.posts.find((p: { post: { id: string } }) => p.post.id === young.id);
    expect(row.mature).toBe(false);
    expect(row.pace).toBeGreaterThan(0);
  });
});

describe("context", () => {
  it("creates nested data folders", () => {
    const dir = join(mkdtempSync(join(tmpdir(), "ig-studio-")), "a", "b");
    const ctx = createContext({ dataDir: dir, dbPath: ":memory:", pluginDir: "", voicePath: "", claudeBin: "claude" });
    expect(readdirSync(dir).sort()).toEqual(["uploads", "workspace"]);
    expect(ctx.source().live).toBe(false);
  });

  it("records hourly views of a live account's posts younger than a week, never of the demo", async () => {
    let clock = new Date("2026-10-27T12:00:00Z");
    const media = [
      { id: "fresh", media_type: "VIDEO", media_product_type: "REELS", permalink: "p", timestamp: "2026-10-26T12:00:00+0000" },
      { id: "nostats", media_type: "IMAGE", permalink: "p", timestamp: "2026-10-26T12:00:00+0000" },
      { id: "old", media_type: "VIDEO", media_product_type: "REELS", permalink: "p", timestamp: "2026-10-01T12:00:00+0000" },
      { id: "week", media_type: "VIDEO", media_product_type: "REELS", permalink: "p", timestamp: "2026-10-20T12:00:00+0000" },
    ];
    const fetch = (async (url: string | URL) => {
      const u = new URL(String(url));
      if (u.pathname.endsWith("/me/media")) return new Response(JSON.stringify({ data: media }));
      const views = /\/(fresh|week)\//.test(u.pathname) && u.searchParams.get("metric")!.includes("views") ? [{ name: "views", values: [{ value: 500 }] }] : [];
      return new Response(JSON.stringify({ data: views }));
    }) as typeof globalThis.fetch;
    const dir = mkdtempSync(join(tmpdir(), "ig-studio-"));
    const ctx = createContext({ dataDir: dir, dbPath: ":memory:", pluginDir: "", voicePath: "", claudeBin: "claude", fetch, now: () => clock });
    expect(await ctx.recordViews()).toBe(0); // demo
    ctx.storeToken("T");
    expect(await ctx.recordViews()).toBe(1);
    clock = new Date(clock.getTime() + 59 * 60_000);
    expect(await ctx.recordViews()).toBe(0); // within the hour
    clock = new Date(clock.getTime() + 60_000);
    expect(await ctx.recordViews()).toBe(1);
    expect(ctx.store.viewSnapshots(["fresh", "nostats", "old", "week"]).map((s) => [s.postId, s.views])).toEqual([
      ["fresh", 500],
      ["fresh", 500],
    ]);
  });

  it("caches post insights for ten minutes", async () => {
    let clock = new Date("2026-10-27T12:00:00Z");
    let calls = 0;
    const fetch = (async (url: string | URL) => {
      if (String(url).includes("/insights") && String(url).includes("reach")) calls++; // the base request, not the reel one
      return new Response(JSON.stringify({ data: [{ name: "reach", values: [{ value: calls }] }] }));
    }) as typeof globalThis.fetch;
    const dir = mkdtempSync(join(tmpdir(), "ig-studio-"));
    const ctx = createContext({ dataDir: dir, dbPath: ":memory:", pluginDir: "", voicePath: "", claudeBin: "claude", fetch, now: () => clock });
    ctx.storeToken("T");
    const posts = await new DemoSource(clock).posts(1);
    expect((await ctx.insights(posts))["demo-1"]).toEqual({ reach: 1 });
    clock = new Date(clock.getTime() + 9 * 60_000);
    expect((await ctx.insights(posts))["demo-1"]).toEqual({ reach: 1 });
    clock = new Date(clock.getTime() + 60_000); // exactly ten minutes after the fetch
    expect((await ctx.insights(posts))["demo-1"]).toEqual({ reach: 2 });
  });
});

describe("insights kept in the database", () => {
  function counting(fail = false) {
    let calls = 0;
    const fetch = (async (url: string | URL) => {
      if (String(url).includes("/insights") && String(url).includes("reach")) calls++;
      if (fail) return new Response(JSON.stringify({ error: { message: "busy", code: 4 } }), { status: 400 });
      return new Response(JSON.stringify({ data: [{ name: "reach", values: [{ value: calls }] }] }));
    }) as typeof globalThis.fetch;
    return { fetch, calls: () => calls };
  }

  it("keeps a week-old post's insights for six hours, across a restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ig-studio-"));
    let clock = new Date("2026-10-27T12:00:00Z");
    const { fetch, calls } = counting();
    const open = () => createContext({ dataDir: dir, dbPath: join(dir, "db.sqlite"), pluginDir: "", voicePath: "", claudeBin: "claude", fetch, now: () => clock });
    const first = open();
    first.storeToken("T");
    const old = (await new DemoSource(clock).posts(36)).filter((p) => p.surface === "FEED" && clock.getTime() - p.postedAt.getTime() > 8 * 86_400_000).slice(0, 1);
    expect((await first.insights(old))[old[0]!.id]).toEqual({ reach: 1 });
    clock = new Date(clock.getTime() + 6 * 3_600_000 - 1);
    expect((await open().insights(old))[old[0]!.id]).toEqual({ reach: 1 });
    expect(calls()).toBe(1);
    clock = new Date(clock.getTime() + 1);
    expect((await open().insights(old))[old[0]!.id]).toEqual({ reach: 2 });
  });

  it("treats a post exactly a week old as young, refreshing it after ten minutes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ig-studio-"));
    let clock = new Date("2026-10-27T12:00:00Z");
    const { fetch } = counting();
    const ctx = createContext({ dataDir: dir, dbPath: ":memory:", pluginDir: "", voicePath: "", claudeBin: "claude", fetch, now: () => clock });
    ctx.storeToken("T");
    const [demo] = await new DemoSource(clock).posts(1);
    const post = { ...demo!, postedAt: new Date(clock.getTime() - 7 * 86_400_000 + 11 * 60_000) };
    expect((await ctx.insights([post]))[post.id]).toEqual({ reach: 1 });
    clock = new Date(clock.getTime() + 11 * 60_000);
    expect((await ctx.insights([post]))[post.id]).toEqual({ reach: 2 });
  });

  it("asks again after a failure instead of keeping the empty answer", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ig-studio-"));
    const clock = new Date("2026-10-27T12:00:00Z");
    const { fetch, calls } = counting(true);
    const ctx = createContext({ dataDir: dir, dbPath: ":memory:", pluginDir: "", voicePath: "", claudeBin: "claude", fetch, now: () => clock });
    ctx.storeToken("T");
    const posts = await new DemoSource(clock).posts(1);
    expect(await ctx.insights(posts)).toEqual({ "demo-1": {} });
    expect(calls()).toBe(2); // the full metric set, then the safe one
    await ctx.insights(posts);
    expect(calls()).toBe(4);
  });

  it("forgets saved insights when the token changes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ig-studio-"));
    const clock = new Date("2026-10-27T12:00:00Z");
    const { fetch, calls } = counting();
    const ctx = createContext({ dataDir: dir, dbPath: ":memory:", pluginDir: "", voicePath: "", claudeBin: "claude", fetch, now: () => clock });
    ctx.storeToken("T");
    const posts = await new DemoSource(clock).posts(1);
    await ctx.insights(posts);
    ctx.storeToken("T2");
    expect((await ctx.insights(posts))["demo-1"]).toEqual({ reach: 2 });
    expect(calls()).toBe(2);
  });
});

describe("playbook", () => {
  it("serves the guidelines and says whether the full book is present", async () => {
    const { app, dir } = setup();
    const first = (await request(app).get("/api/playbook").expect(200)).body;
    expect(first.hasFullText).toBe(false);
    expect(first.playbook.rules).toHaveLength(10);
    expect(first.thresholds.skipTarget).toBe(0.4);
    mkdirSync(join(dir, "playbook"));
    writeFileSync(join(dir, "playbook", "viral-reels-playbook.txt"), "BOOK");
    expect((await request(app).get("/api/playbook")).body.hasFullText).toBe(true);
  });

  it("lints an opening line and a caption", async () => {
    const { app } = setup();
    const res = await request(app).post("/api/playbook/lint").send({ opening: "Всем привет", caption: "" }).expect(200);
    expect(res.body.opening.map((i: { code: string }) => i.code)).toContain("greeting");
    expect(res.body.caption.map((i: { code: string }) => i.code)).toEqual(["blank"]);
    await request(app).post("/api/playbook/lint").send({ opening: 5 }).expect(400);
  });

  it("adds the guidelines and the user's book to skill runs unless turned off", async () => {
    const { app, dir } = setup();
    mkdirSync(join(dir, "playbook"));
    writeFileSync(join(dir, "playbook", "viral-reels-playbook.txt"), "FULL BOOK TEXT");
    await request(app).post("/api/ai/runs").send({ skill: "ig-reel", request: "x" }).expect(200);
    expect(spawnedArgs.at(-1)![1]).toContain("Guidelines to follow");
    expect(spawnedArgs.at(-1)![1]).toContain("FULL BOOK TEXT");
    await request(app).post("/api/ai/runs").send({ skill: "ig-reel", request: "x", usePlaybook: false }).expect(200);
    expect(spawnedArgs.at(-1)![1]).not.toContain("Guidelines to follow");
  });

  it("puts a scorecard on every post", async () => {
    const { app } = setup();
    const rows = (await request(app).get("/api/posts?limit=5").expect(200)).body;
    expect(rows[0].scorecard).toHaveProperty("sharesPer100Likes");
    expect(rows[0].scorecard).toHaveProperty("advice");
  });
});

describe("login through a normal Instagram tab", () => {
  it("keeps the app secret out of the settings it sends back", async () => {
    const { app } = setup();
    const before = (await request(app).get("/api/settings")).body;
    expect(before).toMatchObject({ igAppId: "", hasAppSecret: false, redirectUri: "https://localhost/ig-studio/callback" });
    await request(app).put("/api/settings").send({ igAppId: "123", igAppSecret: "S3CRET" }).expect(200);
    const after = (await request(app).get("/api/settings")).body;
    expect(after).toMatchObject({ igAppId: "123", hasAppSecret: true });
    expect(JSON.stringify(after)).not.toContain("S3CRET");
  });

  it("builds the authorize link once the app id is set", async () => {
    const { app } = setup();
    await request(app).get("/api/auth/url").expect(400);
    await request(app).put("/api/settings").send({ igAppId: "123" }).expect(200);
    const { url } = (await request(app).get("/api/auth/url").expect(200)).body;
    expect(new URL(url).searchParams.get("client_id")).toBe("123");
    expect(new URL(url).searchParams.get("redirect_uri")).toBe("https://localhost/ig-studio/callback");
  });

  it("turns the pasted address into a stored 60-day token", async () => {
    const fetch = (async (input: string | URL) => {
      const url = String(input);
      const body = url.includes("api.instagram.com/oauth/access_token")
        ? { access_token: "SHORT", user_id: 1 }
        : url.includes("graph.instagram.com/access_token")
          ? { access_token: "LONG", expires_in: 5184000 }
          : { user_id: "1784", username: "nicetas.leonidas" };
      return new Response(JSON.stringify(body));
    }) as typeof globalThis.fetch;
    const { app, ctx } = setup(fetch);
    await request(app).post("/api/auth/exchange").send({ pasted: "https://localhost/ig-studio/callback?code=C#_" }).expect(400);
    await request(app).put("/api/settings").send({ igAppId: "123" }).expect(200);
    expect((await request(app).post("/api/auth/exchange").send({ pasted: "https://localhost/ig-studio/callback?code=C#_" }).expect(400)).body.error).toContain("секрет");
    await request(app).put("/api/settings").send({ igAppId: "123", igAppSecret: "S" }).expect(200);
    const res = await request(app).post("/api/auth/exchange").send({ pasted: "https://localhost/ig-studio/callback?code=C#_" }).expect(200);
    expect(res.body).toEqual({ ok: true, username: "nicetas.leonidas", expiresInSeconds: 5184000 });
    expect(ctx.store.getSetting("token")).toBe("LONG");
    const bad = await request(app).post("/api/auth/exchange").send({ pasted: "https://localhost/cb?x=1" }).expect(400);
    expect(bad.body.error).toMatch(/No code/);
  });
});

describe("trial reel queue", () => {
  async function upload(app: ReturnType<typeof createApp>, name: string): Promise<string> {
    return (await request(app).post("/api/uploads").attach("file", Buffer.from("v"), name).expect(200)).body.name;
  }
  /** Two slots a day, so the tests below see slots fill up within a day and roll over to the next. */
  async function twoSlots(app: ReturnType<typeof createApp>): Promise<void> {
    await request(app).put("/api/trials/slots").send({ times: ["16:00", "17:00"], timeZone: "UTC" }).expect(200);
  }

  it("starts with one reel a day at 18:00 UTC and an empty queue", async () => {
    const { app } = setup();
    expect((await request(app).get("/api/trials").expect(200)).body).toEqual({
      slots: { times: ["18:00"], timeZone: "UTC" },
      slotWarning: null,
      queue: [],
      history: [],
      accountTrials: expect.any(Array),
    });
  });

  it("saves slots and rejects a time that does not exist", async () => {
    const { app } = setup();
    expect((await request(app).put("/api/trials/slots").send({ times: ["18:00", "09:30"], timeZone: "local" }).expect(200)).body).toEqual({ ok: true });
    expect((await request(app).get("/api/trials")).body.slots).toEqual({ times: ["09:30", "18:00"], timeZone: "local" }); // saved sorted
    await request(app).put("/api/trials/slots").send({ times: ["25:00"], timeZone: "UTC" }).expect(400);
    await request(app).put("/api/trials/slots").send({ times: ["16:00", "16:00"], timeZone: "UTC" }).expect(400);
  });

  it("queues a batch into the next free slots, after anything already queued", async () => {
    const { app } = setup(); // now = 2026-10-27T12:00Z
    await twoSlots(app);
    const a = await upload(app, "a.mp4");
    const b = await upload(app, "b.mp4");
    const c = await upload(app, "c.mp4");
    await request(app).post("/api/trials").send({ graduation: "MANUAL", items: [{ videoFile: a, caption: "A" }, { videoFile: b, caption: "B" }] }).expect(200);
    const added = await request(app).post("/api/trials").send({ graduation: "SS_PERFORMANCE", items: [{ videoFile: c, caption: "C" }] }).expect(200);
    expect(added.body).toMatchObject({ ok: true, ids: [expect.any(Number)] });
    const { queue } = (await request(app).get("/api/trials")).body;
    expect(queue.map((q: { request: { caption: string; trial: string }; dueAt: string }) => [q.request.caption, q.request.trial, q.dueAt])).toEqual([
      ["A", "MANUAL", "2026-10-27T16:00:00.000Z"],
      ["B", "MANUAL", "2026-10-27T17:00:00.000Z"],
      ["C", "SS_PERFORMANCE", "2026-10-28T16:00:00.000Z"],
    ]);
  });

  it("rejects an empty batch, an unknown file and a wrong graduation", async () => {
    const { app } = setup();
    await request(app).post("/api/trials").send({ graduation: "MANUAL", items: [] }).expect(400);
    await request(app).post("/api/trials").send({ graduation: "MANUAL", items: [{ videoFile: "nope.mp4", caption: "" }] }).expect(400);
    const a = await upload(app, "a.mp4");
    await request(app).post("/api/trials").send({ graduation: "SOMETIMES", items: [{ videoFile: a, caption: "" }] }).expect(400);
  });

  it("moves a reel up the queue, and closes the gap a cancelled one leaves", async () => {
    const { app } = setup();
    await twoSlots(app);
    const files = [await upload(app, "a.mp4"), await upload(app, "b.mp4"), await upload(app, "c.mp4")];
    await request(app).post("/api/trials").send({ graduation: "MANUAL", items: files.map((f, i) => ({ videoFile: f, caption: "ABC"[i] })) }).expect(200);
    const queue = () => request(app).get("/api/trials").then((r) => r.body.queue as { id: number; dueAt: string; request: { caption: string } }[]);
    const [, b] = await queue();
    expect((await request(app).post(`/api/trials/${b!.id}/move`).send({ direction: "up" }).expect(200)).body).toEqual({ ok: true });
    expect((await queue()).map((q) => q.request.caption)).toEqual(["B", "A", "C"]);
    await request(app).delete(`/api/schedule/${b!.id}`).expect(200);
    expect((await request(app).post("/api/trials/repack").expect(200)).body).toEqual({ ok: true });
    expect((await queue()).map((q) => [q.request.caption, q.dueAt])).toEqual([
      ["A", "2026-10-27T16:00:00.000Z"],
      ["C", "2026-10-27T17:00:00.000Z"],
    ]);
    await request(app).post("/api/trials/999/move").send({ direction: "up" }).expect(400);
  });

  it("publishes a due trial reel and lists it in the history", async () => {
    const { app, ctx } = setup();
    await twoSlots(app);
    const a = await upload(app, "a.mp4");
    await request(app).post("/api/trials").send({ graduation: "MANUAL", items: [{ videoFile: a, caption: "A" }] }).expect(200);
    await ctx.scheduler.tick(new Date("2026-10-27T16:00:00Z"));
    const body = (await request(app).get("/api/trials")).body;
    expect(body.queue).toEqual([]);
    expect(body.history.map((h: { request: { caption: string }; state: { status: string } }) => [h.request.caption, h.state.status])).toEqual([["A", "published"]]);
  });

  it("lists the account's trial reels, newest first, with their numbers and links", async () => {
    const { app } = setup();
    const { accountTrials } = (await request(app).get("/api/trials").expect(200)).body;
    expect(accountTrials.length).toBeGreaterThan(0);
    expect(accountTrials.every((t: { status: string; ours: boolean; post: { permalink: string; surface: string; sharedToFeed: boolean } }) =>
      t.status === "trial" && !t.ours && t.post.surface === "REELS" && t.post.sharedToFeed === false && t.post.permalink.startsWith("https://"))).toBe(true);
    const dates = accountTrials.map((t: { post: { postedAt: string } }) => t.post.postedAt);
    expect(dates).toEqual([...dates].sort().reverse());
    expect(accountTrials[0].insights.reach).toBeGreaterThan(0);
  });

  it("keeps ordinary posts out of the trial queue and history", async () => {
    const { app } = setup();
    await request(app).post("/api/publish").send({ request: { kind: "image", imageUrl: "https://x/y.jpg", caption: "" }, dueAt: "2026-11-01T10:00:00Z" }).expect(200);
    await request(app).post("/api/publish").send({ request: { kind: "image", imageUrl: "https://x/y.jpg", caption: "" } }).expect(200);
    expect((await request(app).get("/api/trials")).body).toMatchObject({ queue: [], history: [] });
  });

  it("lists the newest published trial reel first", async () => {
    const { app, ctx } = setup();
    await twoSlots(app);
    const files = [await upload(app, "a.mp4"), await upload(app, "b.mp4")];
    await request(app).post("/api/trials").send({ graduation: "MANUAL", items: files.map((f, i) => ({ videoFile: f, caption: "AB"[i] })) }).expect(200);
    await ctx.scheduler.tick(new Date("2026-10-27T18:00:00Z"));
    expect((await request(app).get("/api/trials")).body.history.map((h: { request: { caption: string } }) => h.request.caption)).toEqual(["B", "A"]);
  });
});
