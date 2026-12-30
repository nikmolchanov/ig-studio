import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import request from "supertest";
import { describe, expect, it } from "vitest";
import type { Exec } from "../src/media/exec.ts";
import { createApp } from "../src/server/app.ts";
import { createContext } from "../src/server/context.ts";

const now = new Date("2026-11-03T12:00:00Z");
const PROBE = JSON.stringify({ streams: [{ codec_type: "video", width: 3840, height: 2160 }], format: { duration: "20" } });
const KEYS = Array.from({ length: 20 }, (_, i) => `${(i * 1.001).toFixed(6)},K__\n${(i * 1.001 + 0.5).toFixed(6)},___`).join("\n");
/** One keyframe a second; colourful and moving from 8 to 13 s. */
const SIGNALS = Array.from({ length: 20 }, (_, t) => {
  const hot = t >= 8 && t < 13;
  return `frame:${t} pts:${t} pts_time:${t}\nlavfi.signalstats.YAVG=60\nlavfi.signalstats.SATAVG=${hot ? 30 : 5}\nlavfi.signalstats.YDIF=${hot ? 9 : 1}`;
}).join("\n");
const LC_APP = "/Applications/LosslessCut.app";

interface Options {
  losslessCut?: boolean;
  /** LosslessCut's API: answering, open without it, or not running. */
  lc?: "listening" | "running" | "closed";
  /** What its next export wrote, by piece name; [] for a failed export. */
  exports?: string[];
  /** Where it wrote them; default next to the project it opened. */
  exportDir?: string;
  /** The export comes only once this settles; a rejection is LosslessCut gone. */
  exported?: () => Promise<void>;
}

function setup(opts: Options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ig-cuts-"));
  const footage = realpathSync(mkdtempSync(join(tmpdir(), "ig-footage-")));
  const runs: [string, string[]][] = [];
  const exec: Exec = async (bin, args) => {
    runs.push([bin, args]);
    if (bin === "ffprobe") return { stdout: args.includes("packet=pts_time,flags") ? KEYS : PROBE, stderr: "" };
    if (bin === "ffmpeg" && args.includes("-skip_frame")) return { stdout: SIGNALS, stderr: "" };
    if (bin === "ffmpeg") writeFileSync(args.at(-1)!, `cut of ${args[args.indexOf("-i") + 1]}`);
    if (bin === "pgrep") return { stdout: opts.lc === "running" ? "4242\n" : "", stderr: "" };
    return { stdout: "", stderr: "" };
  };
  let opened = "";
  const fetchFn = (async (url: string, init: RequestInit = {}) => {
    if (opts.lc !== "listening") throw new TypeError("fetch failed");
    if (url.endsWith("/api/action/openFiles")) opened = (JSON.parse(String(init.body)) as string[])[0]!;
    if (url.endsWith("/api/await-event/export-complete")) {
      await opts.exported?.();
      const paths = (opts.exports ?? []).map((name) => join(opts.exportDir ?? dirname(opened), name));
      for (const p of paths) writeFileSync(p, `exported ${basename(p)}`);
      return Response.json({ eventName: "export-complete", ...(paths.length ? { paths } : {}) });
    }
    return new Response("ok");
  }) as typeof fetch;
  const ctx = createContext({
    dataDir: dir,
    dbPath: ":memory:",
    pluginDir: join(import.meta.dirname, "../vendor/instagram-agent"),
    voicePath: join(dir, "voice.md"),
    claudeBin: "claude",
    now: () => now,
    exec,
    fetch: fetchFn,
    wait: async () => {},
    tools: { whisperPython: null, whisperModel: null, rhythmPython: null, losslessCut: opts.losslessCut ? LC_APP : null },
  });
  mkdirSync(join(footage, "100MEDIA"));
  const clip = join(footage, "100MEDIA", "DJI_0001.MP4");
  writeFileSync(clip, "video bytes");
  writeFileSync(join(footage, "100MEDIA", "._DJI_0001.MP4"), "apple double");
  writeFileSync(join(footage, "100MEDIA", "notes.txt"), "text");
  const app = createApp(ctx);
  const idle = () => (app.locals.cuts as { idle(): Promise<void> }).idle();
  const useFootage = () => request(app).put("/api/cuts/folders").send({ folders: [footage] }).expect(200);
  return { app, ctx, dir, footage, clip, runs, idle, useFootage, opened: () => opened };
}

type Listing = { folders: string[]; files: { path: string; name: string; folder: string; size: number }[]; losslessCut: { installed: boolean; state: string; files: string[]; error: string | null } };
const listing = async (app: ReturnType<typeof setup>["app"]) => (await request(app).get("/api/cuts").expect(200)).body as Listing;

describe("footage to cut", () => {
  it("lists the videos in the uploads and the footage folders, newest first, without macOS's ._ files", async () => {
    const { app, ctx, footage, clip, useFootage } = setup();
    writeFileSync(join(ctx.uploadsDir, "reel.mp4"), "reel");
    utimesSync(clip, new Date("2026-01-01"), new Date("2026-01-01"));
    // Two folders down is still footage; three is not.
    mkdirSync(join(footage, "a", "b", "c"), { recursive: true });
    writeFileSync(join(footage, "a", "b", "two-down.mov"), "v");
    writeFileSync(join(footage, "a", "b", "c", "three-down.mp4"), "v");
    utimesSync(join(footage, "a", "b", "two-down.mov"), new Date("2026-02-01"), new Date("2026-02-01"));
    expect((await listing(app)).files.map((f) => f.name)).toEqual(["reel.mp4"]);
    await useFootage();
    const body = await listing(app);
    expect(body.folders).toEqual([footage]);
    expect(body.files.map((f) => [f.name, f.folder])).toEqual([
      ["reel.mp4", "Загрузки"],
      ["two-down.mov", footage],
      ["DJI_0001.MP4", footage],
    ]);
    expect(body.files[2]).toMatchObject({ path: clip, size: 11 });
  });

  it("takes only folders that exist, by their full path or from the home folder", async () => {
    const { app } = setup();
    expect((await request(app).put("/api/cuts/folders").send({ folders: ["~/no-such-footage-folder"] }).expect(400)).body.error).toContain(join(homedir(), "no-such-footage-folder"));
    await request(app).put("/api/cuts/folders").send({ folders: ["relative/path"] }).expect(400);
    expect((await request(app).put("/api/cuts/folders").send({ folders: [" "] }).expect(400)).body.error).not.toContain("Нет такой папки");
    await request(app).put("/api/cuts/folders").send({ folders: Array.from({ length: 11 }, () => tmpdir()) }).expect(400);
    const { app: other, clip } = setup();
    await request(other).put("/api/cuts/folders").send({ folders: [clip] }).expect(400);
    expect((await request(other).put("/api/cuts/folders").send({ folders: [] }).expect(200)).body).toEqual({ ok: true });
  });

  it("describes a clip: its length, picture, size and keyframes", async () => {
    const { app, clip, useFootage } = setup();
    await useFootage();
    const { body } = await request(app).get("/api/cuts/info").query({ path: clip }).expect(200);
    expect(body).toMatchObject({ path: clip, name: "DJI_0001.MP4", duration: 20, width: 3840, height: 2160, hasAudio: false, size: 11, keyInterval: 1.001 });
    expect(body.misfit).toBe("Для публикации через Instagram это слишком: 3840 px в ширину (можно до 1920)");
    expect(body.keyframes.slice(0, 3)).toEqual([0, 1.001, 2.002]);
  });

  it("touches nothing outside the uploads and footage folders, and nothing but videos", async () => {
    const { app, footage, useFootage } = setup();
    await request(app).get("/api/cuts/info").query({ path: join(footage, "100MEDIA", "DJI_0001.MP4") }).expect(400);
    await useFootage();
    const outside = join(mkdtempSync(join(tmpdir(), "ig-outside-")), "secret.mp4");
    writeFileSync(outside, "secret");
    symlinkSync(outside, join(footage, "link.mp4"));
    for (const path of [outside, join(footage, "link.mp4"), join(footage, "100MEDIA", "notes.txt"), join(footage, "missing.mp4"), "/etc/hosts"]) {
      await request(app).get("/api/cuts/info").query({ path }).expect(400);
      await request(app).get("/api/cuts/video").query({ path }).expect(400);
    }
    await request(app).get("/api/cuts/info").expect(400);
  });

  it("plays a clip to the page, a range at a time", async () => {
    const { app, clip, useFootage } = setup();
    await useFootage();
    expect((await request(app).get("/api/cuts/video").query({ path: clip }).responseType("blob").expect(200)).body.toString()).toBe("video bytes");
    const part = await request(app).get("/api/cuts/video").query({ path: clip }).set("Range", "bytes=0-4").responseType("blob").expect(206);
    expect(part.body.toString()).toBe("video");
  });

  it("suggests the most colourful, moving stretches, measured on keyframes", async () => {
    const { app, clip, runs, useFootage } = setup();
    await useFootage();
    const { body } = await request(app).post("/api/cuts/suggest").send({ path: clip, length: 5, count: 2 }).expect(200);
    expect(body.segments).toEqual([{ start: 0, end: 5 }, { start: 8, end: 13 }]);
    expect(runs.some(([bin, args]) => bin === "ffmpeg" && args.includes("-skip_frame"))).toBe(true);
    await request(app).post("/api/cuts/suggest").send({ path: clip, length: 1, count: 2 }).expect(400);
    await request(app).post("/api/cuts/suggest").send({ path: clip, length: 5, count: 11 }).expect(400);
    await request(app).post("/api/cuts/suggest").send({ path: clip, length: 5, count: 0 }).expect(400);
  });
});

describe("cutting without re-encoding", () => {
  it("cuts each piece from its keyframe into the uploads, under a name of its own", async () => {
    const { app, ctx, clip, runs, useFootage } = setup();
    await useFootage();
    const { body } = await request(app).post("/api/cuts").send({ path: clip, segments: [{ start: 2.5, end: 4.2 }, { start: 8, end: 13 }], merge: false }).expect(200);
    expect(body).toEqual({
      files: [
        { name: "cut-DJI_0001-1.mp4", url: "/media/cut-DJI_0001-1.mp4" },
        { name: "cut-DJI_0001-2.mp4", url: "/media/cut-DJI_0001-2.mp4" },
      ],
      cuts: [
        { start: 2.002, end: 4.2, asked: 2.5 },
        { start: 7.007, end: 13, asked: 8 },
      ],
    });
    expect(readFileSync(join(ctx.uploadsDir, "cut-DJI_0001-1.mp4"), "utf8")).toBe(`cut of ${clip}`);
    expect(runs.find(([bin]) => bin === "ffmpeg")![1].slice(0, 7)).toEqual(["-y", "-ss", "2.002", "-i", clip, "-t", "2.198"]);
    expect(runs.filter(([bin]) => bin === "ffmpeg").map(([, args]) => args.at(-1))).toEqual([join(ctx.uploadsDir, "cut-DJI_0001-1.mp4"), join(ctx.uploadsDir, "cut-DJI_0001-2.mp4")]);
    // Cut again: the earlier files stay.
    const again = (await request(app).post("/api/cuts").send({ path: clip, segments: [{ start: 2.5, end: 4.2 }], merge: false }).expect(200)).body;
    expect(again.files[0].name).toBe("cut-DJI_0001-1-2.mp4");
  });

  it("glues the pieces into one file, leaving no parts behind", async () => {
    const { app, ctx, dir, clip, runs, useFootage } = setup();
    await useFootage();
    const { body } = await request(app).post("/api/cuts").send({ path: clip, segments: [{ start: 2.5, end: 4.2 }, { start: 8, end: 13 }], merge: true }).expect(200);
    expect(body.files).toEqual([{ name: "cut-DJI_0001.mp4", url: "/media/cut-DJI_0001.mp4" }]);
    expect(body.cuts).toHaveLength(2);
    const concat = runs.find(([bin, args]) => bin === "ffmpeg" && args.includes("concat"))![1];
    expect(concat.at(-1)).toBe(join(ctx.uploadsDir, "cut-DJI_0001.mp4"));
    expect(existsSync(concat[concat.indexOf("-i") + 1]!)).toBe(false);
    expect((await listing(app)).files.map((f) => f.name)).toEqual(["cut-DJI_0001.mp4", "DJI_0001.MP4"]);
    expect(readdirSync(join(dir, "work"))).toEqual([]);
    // Again, now that the work folder is there.
    expect((await request(app).post("/api/cuts").send({ path: clip, segments: [{ start: 8, end: 13 }], merge: true }).expect(200)).body.files[0].name).toBe("cut-DJI_0001-2.mp4");
  });

  it("refuses, in words, pieces it cannot cut", async () => {
    const { app, clip, useFootage } = setup();
    await useFootage();
    expect((await request(app).post("/api/cuts").send({ path: clip, segments: [{ start: 3, end: 3.2 }], merge: false }).expect(400)).body.error).toBe("Кусок 1 короче 0,5 с");
    await request(app).post("/api/cuts").send({ path: clip, segments: [], merge: false }).expect(400);
    await request(app).post("/api/cuts").send({ path: clip, segments: [{ start: 1, end: 2 }] }).expect(400);
  });
});

describe("LosslessCut", () => {
  it("is offered only when installed", async () => {
    const { app, clip, useFootage } = setup();
    await useFootage();
    expect((await listing(app)).losslessCut).toEqual({ installed: false, state: "idle", files: [], error: null });
    await request(app).post("/api/cuts/losslesscut").send({ path: clip, segments: [] }).expect(400);
  });

  it("opens the clip with the pieces marked and takes back what it exports", async () => {
    const { app, ctx, clip, idle, useFootage, opened } = setup({ losslessCut: true, lc: "listening", exports: ["DJI_0001-00.00.02.500-00.00.04.200-Кусок 1.mp4", "DJI_0001-00.00.08.000-00.00.13.000-Кусок 2.mp4"] });
    await useFootage();
    expect((await request(app).post("/api/cuts/losslesscut").send({ path: clip, segments: [{ start: 2.5, end: 4.2 }, { start: 8, end: 13 }] }).expect(200)).body).toEqual({ ok: true, linked: true });
    // A project next to a link to the clip, in IG Studio's own folder: the footage folder stays untouched.
    const project = opened();
    expect(basename(project)).toBe("DJI_0001-proj.llc");
    expect(JSON.parse(readFileSync(project, "utf8")).cutSegments).toEqual([
      { start: 2.5, end: 4.2, name: "Кусок 1" },
      { start: 8, end: 13, name: "Кусок 2" },
    ]);
    expect(readlinkSync(join(dirname(project), "DJI_0001.MP4"))).toBe(clip);
    await idle();
    const { losslessCut } = await listing(app);
    expect(losslessCut).toEqual({ installed: true, state: "done", files: ["lc-DJI_0001-1.mp4", "lc-DJI_0001-2.mp4"], error: null });
    expect((await request(app).get("/api/cuts/losslesscut").expect(200)).body).toEqual(losslessCut);
    expect(readFileSync(join(ctx.uploadsDir, "lc-DJI_0001-2.mp4"), "utf8")).toBe("exported DJI_0001-00.00.08.000-00.00.13.000-Кусок 2.mp4");
    expect(existsSync(join(dirname(project), "DJI_0001-00.00.08.000-00.00.13.000-Кусок 2.mp4"))).toBe(false);
  });

  it("says when an export failed", async () => {
    const { app, clip, idle, useFootage } = setup({ losslessCut: true, lc: "listening", exports: [] });
    await useFootage();
    await request(app).post("/api/cuts/losslesscut").send({ path: clip, segments: [] }).expect(200);
    await idle();
    expect((await listing(app)).losslessCut).toMatchObject({ state: "failed", error: "LosslessCut не сохранил ни одного файла" });
  });

  it("says when LosslessCut was closed before exporting", async () => {
    const { app, clip, idle, useFootage } = setup({ losslessCut: true, lc: "listening", exported: () => Promise.reject(new Error("socket hang up")) });
    await useFootage();
    await request(app).post("/api/cuts/losslesscut").send({ path: clip, segments: [] }).expect(200);
    await idle();
    expect((await listing(app)).losslessCut).toMatchObject({ state: "failed", error: "Связь с LosslessCut прервалась: socket hang up" });
  });

  it("takes an export once, by the clip opened last", async () => {
    let release = () => {};
    const exported = new Promise<void>((done) => (release = done));
    const { app, ctx, clip, idle, useFootage } = setup({ losslessCut: true, lc: "listening", exports: ["a.mp4", "b.mp4"], exported: () => exported });
    await useFootage();
    await request(app).post("/api/cuts/losslesscut").send({ path: clip, segments: [] }).expect(200);
    await request(app).post("/api/cuts/losslesscut").send({ path: clip, segments: [{ start: 1, end: 2 }] }).expect(200);
    expect((await listing(app)).losslessCut.state).toBe("waiting");
    release();
    await idle();
    await new Promise((done) => setTimeout(done, 20));
    expect((await listing(app)).losslessCut).toEqual({ installed: true, state: "done", files: ["lc-DJI_0001-1.mp4", "lc-DJI_0001-2.mp4"], error: null });
    expect(readdirSync(ctx.uploadsDir).filter((f) => f.startsWith("lc-"))).toEqual(["lc-DJI_0001-1.mp4", "lc-DJI_0001-2.mp4"]);
  });

  it("copies an export saved outside its folder, leaving the original", async () => {
    const elsewhere = mkdtempSync(join(tmpdir(), "ig-lc-out-"));
    const { app, ctx, clip, idle, useFootage } = setup({ losslessCut: true, lc: "listening", exports: ["DJI_0001-cut.MP4"], exportDir: elsewhere });
    await useFootage();
    await request(app).post("/api/cuts/losslesscut").send({ path: clip, segments: [] }).expect(200);
    await idle();
    expect(readFileSync(join(ctx.uploadsDir, "lc-DJI_0001-1.mp4"), "utf8")).toBe("exported DJI_0001-cut.MP4");
    expect(existsSync(join(elsewhere, "DJI_0001-cut.MP4"))).toBe(true);
  });

  it("collects the exports by hand when LosslessCut was open without its link", async () => {
    const { app, ctx, dir, clip, runs, useFootage } = setup({ losslessCut: true, lc: "running" });
    await useFootage();
    expect((await request(app).post("/api/cuts/losslesscut").send({ path: clip, segments: [{ start: 1, end: 3 }] }).expect(200)).body).toEqual({ ok: true, linked: false });
    expect((await listing(app)).losslessCut.state).toBe("unlinked");
    expect((await request(app).post("/api/cuts/losslesscut/collect").expect(400)).body.error).toContain("пока нет");
    const project = runs.find(([bin]) => bin === "open")![1].at(-1)!;
    expect(project.startsWith(join(dir, "cuts"))).toBe(true);
    writeFileSync(join(dirname(project), "DJI_0001-00.00.01.000-00.00.03.000.mp4"), "by hand");
    expect((await request(app).post("/api/cuts/losslesscut/collect").expect(200)).body).toEqual({ ok: true, files: ["lc-DJI_0001-1.mp4"] });
    expect(readFileSync(join(ctx.uploadsDir, "lc-DJI_0001-1.mp4"), "utf8")).toBe("by hand");
    expect((await listing(app)).losslessCut).toMatchObject({ state: "done", files: ["lc-DJI_0001-1.mp4"] });
  });

  it("has nothing to collect before anything was opened", async () => {
    const { app } = setup({ losslessCut: true });
    await request(app).post("/api/cuts/losslesscut/collect").expect(400);
  });
});
