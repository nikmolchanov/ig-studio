import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { describe, expect, it } from "vitest";
import type { Exec } from "../src/media/exec.ts";
import { createApp } from "../src/server/app.ts";
import { createContext } from "../src/server/context.ts";
import { coverUrl } from "../src/server/covers.ts";

const now = new Date("2026-10-27T12:00:00Z");
const PROBE = JSON.stringify({ streams: [{ codec_type: "video", width: 720, height: 1280 }], format: { duration: "20" } });

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "ig-covers-"));
  const runs: string[][] = [];
  const exec: Exec = async (bin, args) => {
    runs.push([bin, ...args]);
    if (bin === "ffprobe") return { stdout: PROBE, stderr: "" };
    writeFileSync(args.at(-1)!, "jpg");
    return { stdout: "", stderr: "" };
  };
  const ctx = createContext({ dataDir: dir, dbPath: ":memory:", pluginDir: join(import.meta.dirname, "../vendor/instagram-agent"), voicePath: join(dir, "voice.md"), claudeBin: "claude", now: () => now, exec, tools: { losslessCut: null } });
  writeFileSync(join(ctx.uploadsDir, "ab12cd34-salina.mp4"), "video");
  return { app: createApp(ctx), ctx, runs };
}

describe("POST /api/covers", () => {
  it("cuts frames to pick a reel's cover from, named by their time", async () => {
    const { app, ctx, runs } = setup();
    const { body } = await request(app).post("/api/covers").send({ videoFile: "ab12cd34-salina.mp4" }).expect(200);
    // Evenly through the 20 s reel, to half a second before its end.
    expect(body.frames.map((f: { ms: number }) => f.ms)).toEqual([0, 2400, 4900, 7300, 9800, 12200, 14600, 17100, 19500]);
    expect(body.frames[0]).toEqual({ ms: 0, url: "/media/covers/ab12cd34-salina/cover-0.jpg" });
    expect(existsSync(join(ctx.uploadsDir, "covers", "ab12cd34-salina", `cover-${body.frames[3].ms}.jpg`))).toBe(true);
    expect(runs.filter(([bin]) => bin === "ffmpeg")).toHaveLength(9);
  });

  it("refuses a file that is not an upload", async () => {
    const { app } = setup();
    await request(app).post("/api/covers").send({ videoFile: "../ig-studio.db" }).expect(400);
    await request(app).post("/api/covers").send({}).expect(400);
  });

  it("shows a queued reel in the grid by the frame picked as its cover", async () => {
    const { app, ctx } = setup();
    const { body } = await request(app).post("/api/covers").send({ videoFile: "ab12cd34-salina.mp4" }).expect(200);
    const video = join(ctx.uploadsDir, "ab12cd34-salina.mp4");
    ctx.scheduler.schedule({ kind: "reel", videoFile: video, caption: "Salina", shareToFeed: true, trial: null, coverMs: body.frames[2].ms }, new Date("2026-10-29T18:00:00Z"));
    const grid = (await request(app).get("/api/analytics/profile").expect(200)).body.grid;
    expect(grid[0]).toMatchObject({ queued: true, image: body.frames[2].url, caption: "Salina" });
    // No cover picked, or its frame gone: no picture.
    expect(coverUrl(ctx, { kind: "reel", videoFile: video, caption: "", shareToFeed: true, trial: null })).toBeNull();
    expect(coverUrl(ctx, { kind: "reel", videoFile: video, caption: "", shareToFeed: true, trial: null, coverMs: 123 })).toBeNull();
    expect(coverUrl(ctx, { kind: "image", imageUrl: "https://x/y.jpg", caption: "" })).toBe("https://x/y.jpg");
    expect(coverUrl(ctx, { kind: "carousel", caption: "", items: [{ kind: "image", url: "https://x/1.jpg" }, { kind: "video", url: "https://x/2.mp4" }] })).toBe("https://x/1.jpg");
    expect(coverUrl(ctx, { kind: "carousel", caption: "", items: [{ kind: "video", url: "https://x/1.mp4" }, { kind: "video", url: "https://x/2.mp4" }] })).toBeNull();
  });
});
