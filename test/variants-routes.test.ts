import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Spawn } from "../src/ai/runner.ts";
import { median } from "../src/domain/metrics.ts";
import { DemoSource } from "../src/instagram/demo.ts";
import { suggestKinds } from "../src/domain/variants.ts";
import type { Exec } from "../src/media/exec.ts";
import type { MediaTools } from "../src/media/media.ts";
import { createApp } from "../src/server/app.ts";
import { createContext } from "../src/server/context.ts";
import { reelRows } from "../src/server/variants.ts";

const now = new Date("2026-10-27T12:00:00Z");
const PROBE = JSON.stringify({ streams: [{ codec_type: "video", width: 1080, height: 1920 }, { codec_type: "audio" }], format: { duration: "20" } });
/** Four quiet seconds, then cuts at 6 and 12 seconds. */
const SIGNALS = Array.from({ length: 40 }, (_, i) => {
  const t = i / 2;
  const cut = t === 6 || t === 12;
  return `frame:${i} pts:${i} pts_time:${t}\nlavfi.signalstats.YAVG=60\nlavfi.signalstats.SATAVG=${t >= 6 && t < 12 ? 14 : 9}\nlavfi.signalstats.YDIF=${cut ? 12 : 0.2}${cut ? `\nlavfi.scd.time=${t}` : ""}`;
}).join("\n");

const ANSWERS: [string, object][] = [
  ['"hookScore"', { hook: "кратер сверху", hookScore: 7, pacing: "ровно", visuals: "яркая вода", onScreenText: "нет", verdict: "сильный первый кадр", fix: "короче" }],
  ['"working"', { working: ["вид сверху"], notWorking: ["долгое начало"], next: ["снимать кратеры"] }],
  ['"start"', { start: 6, reason: "Кратер сверху" }],
];

let clock = now;

afterEach(() => vi.restoreAllMocks());

/** A minute of a 120 BPM track, quiet until the drop at 30 s. */
const RHYTHM = { duration: 60, tempo: 120.4, beats: Array.from({ length: 119 }, (_, i) => 0.5 + i / 2), energy: Array.from({ length: 600 }, (_, i) => (i >= 300 ? 0.9 : 0.3)), step: 0.1 };

function setup(tools: Partial<MediaTools> = { whisperPython: null, whisperModel: null, rhythmPython: null }, transcript = "[]", media: { probe?: string; signals?: string } = {}) {
  clock = now;
  const dir = mkdtempSync(join(tmpdir(), "ig-variants-"));
  const runs: [string, string[]][] = [];
  const asked: { prompt: string; cwd: string }[] = [];
  const exec: Exec = async (bin, args) => {
    runs.push([bin, args]);
    if (bin === "ffprobe") return { stdout: media.probe ?? PROBE, stderr: "" };
    if (bin === "ffmpeg" && args.includes("-vf") && args[args.indexOf("-vf") + 1]!.includes("signalstats")) return { stdout: media.signals ?? SIGNALS, stderr: "" };
    if (bin === "ffmpeg") writeFileSync(args.at(-1)!, "video");
    if (bin.endsWith("swiftc")) writeFileSync(args[args.indexOf("-o") + 1]!, "bin");
    if (bin.endsWith("render-text")) writeFileSync(args[0]!, "png");
    if (bin === tools.rhythmPython) return { stdout: `${JSON.stringify(RHYTHM)}\n`, stderr: "" };
    return { stdout: bin === tools.whisperPython ? transcript : "", stderr: "" };
  };
  const spawn: Spawn = (_bin, args, opts) => {
    const prompt = args[1]!;
    asked.push({ prompt, cwd: opts.cwd });
    const answer = ANSWERS.find(([marker]) => prompt.includes(marker))?.[1] ?? {};
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
    setImmediate(() => {
      child.stdout.end(JSON.stringify({ type: "result", is_error: false, result: `\`\`\`json\n${JSON.stringify(answer)}\n\`\`\`` }));
      child.stderr.end();
      setImmediate(() => child.emit("close", 0));
    });
    return child;
  };
  const ctx = createContext({
    dataDir: dir,
    dbPath: ":memory:",
    pluginDir: join(import.meta.dirname, "../vendor/instagram-agent"),
    voicePath: join(dir, "voice.md"),
    claudeBin: "claude",
    now: () => clock,
    spawn,
    exec,
    tools: { losslessCut: null, ...tools },
  });
  const app = createApp(ctx);
  const idle = () => (app.locals.variants as { idle(): Promise<void> }).idle();
  const giveSource = (id: string) => request(app).post(`/api/sources/${id}`).attach("file", Buffer.from("clip"), "clip.mp4").expect(200);
  return { app, ctx, dir, runs, asked, idle, giveSource };
}

type Row = { id: number; status: string; file: string | null; note: string; error: string | null; sourceId: string; kind: string };
const list = async (app: ReturnType<typeof setup>["app"]) => (await request(app).get("/api/variants").expect(200)).body as { variants: Row[]; candidates: { id: string; multiple: number | null; sourceReady: boolean; suggestions: { kind: string }[]; used: boolean; rotated: boolean }[]; audio: string[]; tools: { transcribe: boolean; rhythm: boolean }; skipWords: string[] };

describe("variant candidates", () => {
  it("lists mature grid reels with suggestions and whether their video is at hand", async () => {
    const { app, giveSource } = setup();
    const body = await list(app);
    expect(body.tools).toEqual({ transcribe: false, rhythm: false });
    expect(body.audio).toEqual([]);
    expect(body.candidates.length).toBeGreaterThan(5);
    const ids = body.candidates.map((c) => c.id);
    expect(ids).not.toContain("demo-1");
    expect(ids).not.toContain("demo-2");
    expect(ids).not.toContain("demo-3");
    expect(body.candidates.every((c) => c.suggestions.length > 0)).toBe(true);
    expect(body.candidates.find((c) => c.id === "demo-4")).toMatchObject({ sourceReady: false, used: false });
    await giveSource("demo-4");
    expect((await list(app)).candidates.find((c) => c.id === "demo-4")?.sourceReady).toBe(true);
  });

  it("measures each reel against the account's median views and normal skip rate", async () => {
    const { app, ctx } = setup();
    const real = DemoSource.prototype.postInsights;
    vi.spyOn(DemoSource.prototype, "postInsights").mockImplementation(async function (this: DemoSource, id: string) {
      return id === "demo-4" ? {} : real.call(this, id);
    });
    const { rows } = await reelRows(ctx);
    const views = median(rows.flatMap((r) => (r.views === null ? [] : [r.views])))!;
    const normal = { skipRate: median(rows.flatMap((r) => (r.skipRate === null ? [] : [r.skipRate]))), views };
    const { candidates } = await list(app);
    for (const c of candidates) {
      const row = rows.find((r) => r.id === c.id)!;
      if (row.views === null) expect(c.multiple).toBeNull();
      else expect(c.multiple).toBeCloseTo(row.views / views, 10);
      const kinds = suggestKinds(row, normal, false).map((s) => s.kind);
      expect(c.suggestions.map((s) => s.kind)).toEqual(kinds.length ? kinds : ["reshare"]);
    }
    expect(candidates.find((c) => c.id === "demo-4")?.multiple).toBeNull();
  });

  it("refuses an upload for an id that is not a media id", async () => {
    const { app } = setup();
    await request(app).post("/api/sources/..%2Fx").attach("file", Buffer.from("x"), "x.mp4").expect(400);
    await request(app).post("/api/sources/demo-4").expect(400);
    await request(app).post("/api/audio").expect(400);
  });
});

describe("making variants", () => {
  it("opens with the moment Claude picks from the frames", async () => {
    const { app, ctx, runs, asked, idle, giveSource } = setup();
    await giveSource("demo-4");
    const { ids } = (await request(app).post("/api/variants").send({ sourceId: "demo-4", kinds: ["hook"] }).expect(200)).body;
    await idle();
    const [v] = (await list(app)).variants;
    expect(v).toMatchObject({ id: ids[0], status: "ready", kind: "hook", sourceId: "demo-4", error: null, note: "Начало с 6 с: Кратер сверху" });
    expect(existsSync(join(ctx.uploadsDir, v!.file!))).toBe(true);
    // Only the candidates are shown: each shot's start and the liveliest windows, two frames each.
    const frames = [...asked[0]!.prompt.matchAll(/f\d+\.jpg \(([\d.]+) с\)/g)].map((m) => Number(m[1]));
    expect(frames).toEqual(expect.arrayContaining([6, 7.5, 12, 13.5]));
    expect(frames.length).toBeLessThanOrEqual(16);
    expect(frames.length).toBeLessThan(20);
    expect(runs.some(([bin, args]) => bin === "ffmpeg" && args.join(" ").includes("trim=start=6:end=9"))).toBe(true);
    expect((await list(app)).candidates.find((c) => c.id === "demo-4")?.used).toBe(true);
  });

  it("remembers the opening Claude picked for a reel until a new video is uploaded", async () => {
    const { app, asked, idle, giveSource } = setup();
    await giveSource("demo-4");
    const hookAsks = () => asked.filter((a) => a.prompt.includes('"start"')).length;
    await request(app).post("/api/variants").send({ sourceId: "demo-4", kinds: ["hook"] }).expect(200);
    await idle();
    await request(app).post("/api/variants").send({ sourceId: "demo-4", kinds: ["hook"] }).expect(200);
    await idle();
    expect(hookAsks()).toBe(1);
    expect((await list(app)).variants.map((v) => [v.status, v.note])).toEqual([
      ["ready", "Начало с 6 с: Кратер сверху"],
      ["ready", "Начало с 6 с: Кратер сверху"],
    ]);
    await giveSource("demo-4");
    await request(app).post("/api/variants").send({ sourceId: "demo-4", kinds: ["hook"] }).expect(200);
    await idle();
    expect(hookAsks()).toBe(2);
  });

  it("fails in words when Instagram gives no video and none was uploaded", async () => {
    const { app, idle } = setup();
    await request(app).post("/api/variants").send({ sourceId: "demo-5", kinds: ["reshare", "pacing"] }).expect(200);
    await idle();
    const rows = (await list(app)).variants;
    expect(rows.map((r) => r.status)).toEqual(["failed", "failed"]);
    expect(rows[0]!.error).toContain("Загрузите исходный файл");
  });

  it("puts the caption's first sentence on screen when there is no speech recognition", async () => {
    const { app, runs, idle, giveSource } = setup();
    await giveSource("demo-4");
    await request(app).post("/api/variants").send({ sourceId: "demo-4", kinds: ["subtitle"] }).expect(200);
    await idle();
    expect((await list(app)).variants[0]).toMatchObject({ status: "ready", note: expect.stringContaining("текст-хук") });
    const text = runs.find(([bin]) => bin.endsWith("render-text"))!;
    expect(text[1].slice(1)).toEqual(["1080", "78", "title", "Мой сетап для съёмки дома"]);
    // ffprobe in this test reports 1080 wide; a 720-wide reel gets a 720-wide text image (see media.test.ts).
  });

  it("turns the on-screen text with a picture turned clockwise, and remembers that for the reel", async () => {
    const { app, runs, idle, giveSource } = setup();
    await giveSource("demo-4");
    expect((await list(app)).candidates.find((c) => c.id === "demo-4")!.rotated).toBe(false);
    await request(app).post("/api/variants").send({ sourceId: "demo-4", kinds: ["subtitle"], rotated: true }).expect(200);
    await idle();
    expect((await list(app)).variants[0]).toMatchObject({ status: "ready", note: "Распознавание речи не установлено — на экран вынесен текст-хук из подписи, текст повёрнут вместе с картинкой" });
    // The line runs along the frame's height (1920 in this test's probe), and the image is turned 90° clockwise.
    expect(runs.find(([bin]) => bin.endsWith("render-text"))![1].slice(1, 3)).toEqual(["1920", "139"]);
    const render = runs.filter(([bin, args]) => bin === "ffmpeg" && args.includes("-filter_complex")).at(-1)![1];
    expect(render[render.indexOf("-filter_complex") + 1]).toContain("[1:v]transpose=1[r1];[0:v][r1]overlay=W*0.8-w/2:(H-h)/2");
    expect((await list(app)).candidates.find((c) => c.id === "demo-4")!.rotated).toBe(true);
    // Without the flag the choice stays; false clears it.
    await request(app).post("/api/variants").send({ sourceId: "demo-4", kinds: ["pacing"] }).expect(200);
    expect((await list(app)).candidates.find((c) => c.id === "demo-4")!.rotated).toBe(true);
    await request(app).post("/api/variants").send({ sourceId: "demo-4", kinds: ["subtitle"], rotated: false }).expect(200);
    await idle();
    expect((await list(app)).candidates.find((c) => c.id === "demo-4")!.rotated).toBe(false);
    expect((await list(app)).variants[0]!.note).toBe("Распознавание речи не установлено — на экран вынесен текст-хук из подписи");
  });

  it("subtitles the speech when whisper is installed", async () => {
    const tools = { whisperPython: "/venv/python", whisperModel: "/m.bin" };
    const { app, runs, idle, giveSource } = setup(tools, '[{"start": 0, "end": 1.5, "text": " Привет"}, {"start": 2, "end": 3, "text": "Пока"}]');
    await giveSource("demo-4");
    await request(app).post("/api/variants").send({ sourceId: "demo-4", kinds: ["subtitle"] }).expect(200);
    await idle();
    expect((await list(app)).variants[0]).toMatchObject({ status: "ready", note: "Субтитры по речи: 2 строки" });
    expect(runs.filter(([bin]) => bin.endsWith("render-text")).map(([, a]) => a.slice(3))).toEqual([["caption", "Привет"], ["caption", "Пока"]]);
    expect((await list(app)).tools.transcribe).toBe(true);
  });

  it("needs a track from the library for a new sound", async () => {
    const { app, dir, runs, idle, giveSource } = setup();
    await giveSource("demo-4");
    await request(app).post("/api/variants").send({ sourceId: "demo-4", kinds: ["audio"] }).expect(400);
    expect((await list(app)).candidates.some((c) => c.suggestions.some((s) => s.kind === "audio"))).toBe(false);
    expect((await request(app).post("/api/audio").attach("file", Buffer.from("mp3"), "Summer Song.mp3").expect(200)).body).toEqual({ ok: true, name: "Summer_Song.mp3" });
    writeFileSync(join(dir, "audio", ".hidden.mp3"), "");
    writeFileSync(join(dir, "audio", "bad name.mp3"), "");
    expect((await list(app)).audio).toEqual(["Summer_Song.mp3"]);
    expect((await list(app)).candidates.every((c) => c.suggestions.some((s) => s.kind === "audio"))).toBe(true);
    await request(app).post("/api/variants").send({ sourceId: "demo-4", kinds: ["audio"], audio: "../voice.md" }).expect(400);
    await request(app).post("/api/variants").send({ sourceId: "demo-4", kinds: ["audio"], audio: "Summer_Song.mp3" }).expect(200);
    await idle();
    expect((await list(app)).variants[0]).toMatchObject({ status: "ready", note: "Звук: Summer_Song.mp3 с начала — ритм не измерен (librosa не установлена)" });
    expect(runs.some(([bin, args]) => bin === "ffmpeg" && args.includes(join(dir, "audio", "Summer_Song.mp3")) && args.join(" ").includes("atrim=0:20,"))).toBe(true);
  });

  it("starts a new track on the drop, with the reel's cuts on beats, measuring each track once", async () => {
    const { app, dir, runs, idle, giveSource } = setup({ whisperPython: null, whisperModel: null, rhythmPython: "/librosa/python" });
    await giveSource("demo-4");
    await request(app).post("/api/audio").attach("file", Buffer.from("mp3"), "drop.mp3").expect(200);
    expect((await list(app)).tools.rhythm).toBe(true);
    await request(app).post("/api/variants").send({ sourceId: "demo-4", kinds: ["audio"], audio: "drop.mp3" }).expect(200);
    await idle();
    // The 20-second reel cuts at 6 and 12 s; every half second is a beat, so both land on one from any beat.
    expect((await list(app)).variants[0]).toMatchObject({ status: "ready", note: "Звук: drop.mp3 с 0:30, 120 BPM, в долю 2 из 2 склеек" });
    expect(runs.some(([bin, args]) => bin === "ffmpeg" && args.join(" ").includes("[1:a]atrim=30:50,"))).toBe(true);
    // The library shows the tempo and where its strongest 15 seconds begin, from the same measurement.
    expect((await request(app).get("/api/audio/drop.mp3/rhythm").expect(200)).body).toEqual({ tempo: 120, duration: 60, best: 30 });
    expect(runs.filter(([bin]) => bin === "/librosa/python")).toHaveLength(1);
    expect(runs.find(([bin]) => bin === "/librosa/python")![1][2]).toMatch(/track\.wav$/);
    expect(existsSync(join(dir, "work"))).toBe(true);
    expect(readdirSync(join(dir, "work"))).toEqual([]);
  });

  it("measures a track again once it was replaced, and knows nothing of tracks not in the library", async () => {
    const { app, dir, runs } = setup({ whisperPython: null, whisperModel: null, rhythmPython: "/librosa/python" });
    await request(app).post("/api/audio").attach("file", Buffer.from("mp3"), "drop.mp3").expect(200);
    await request(app).get("/api/audio/drop.mp3/rhythm").expect(200);
    const later = new Date(Date.now() + 60_000);
    utimesSync(join(dir, "audio", "drop.mp3"), later, later);
    await request(app).get("/api/audio/drop.mp3/rhythm").expect(200);
    expect(runs.filter(([bin]) => bin === "/librosa/python")).toHaveLength(2);
    // The same moment for track and measurement still counts as measured after the track.
    const same = new Date(Date.now() + 120_000);
    utimesSync(join(dir, "audio", "drop.mp3"), same, same);
    utimesSync(join(dir, "audio", ".rhythm", "drop.mp3.json"), same, same);
    await request(app).get("/api/audio/drop.mp3/rhythm").expect(200);
    expect(runs.filter(([bin]) => bin === "/librosa/python")).toHaveLength(2);
    await request(app).get("/api/audio/nope.mp3/rhythm").expect(400);
    writeFileSync(join(dir, "audio", ".hidden.mp3"), "");
    await request(app).get("/api/audio/.hidden.mp3/rhythm").expect(400);
    await request(app).get("/api/audio/..%2Fvoice.md/rhythm").expect(400);
  });

  it("says when librosa is not installed instead of a rhythm", async () => {
    const { app } = setup();
    await request(app).post("/api/audio").attach("file", Buffer.from("mp3"), "drop.mp3").expect(200);
    expect((await request(app).get("/api/audio/drop.mp3/rhythm").expect(200)).body).toBeNull();
  });

  it("rejects an empty or unknown kind", async () => {
    const { app } = setup();
    await request(app).post("/api/variants").send({ sourceId: "demo-4", kinds: [] }).expect(400);
    await request(app).post("/api/variants").send({ sourceId: "demo-4", kinds: ["glitter"] }).expect(400);
  });
});

describe("after a variant is made", () => {
  it("queues it as a trial reel with the source's caption, once", async () => {
    const { app, idle, giveSource } = setup();
    await giveSource("demo-4");
    const { ids } = (await request(app).post("/api/variants").send({ sourceId: "demo-4", kinds: ["reshare"] }).expect(200)).body;
    await idle();
    const queued = (await request(app).post(`/api/variants/${ids[0]}/queue`).send({ graduation: "SS_PERFORMANCE" }).expect(200)).body;
    expect(queued).toEqual({ ok: true, scheduledId: expect.any(Number) });
    const { scheduledId } = queued;
    const queue = (await request(app).get("/api/trials").expect(200)).body.queue;
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({ id: scheduledId, request: { kind: "reel", trial: "SS_PERFORMANCE", shareToFeed: false, caption: expect.stringContaining("Мой сетап для съёмки дома") } });
    expect((await list(app)).variants[0]).toMatchObject({ status: "queued" });
    await request(app).post(`/api/variants/${ids[0]}/queue`).send({ graduation: "MANUAL" }).expect(400);
    await request(app).delete(`/api/variants/${ids[0]}`).expect(400);
    await request(app).post("/api/variants/999/queue").send({ graduation: "MANUAL" }).expect(400);
  });

  it("queues it with a new first line when one is given", async () => {
    const { app, idle, giveSource } = setup();
    await giveSource("demo-4");
    const { ids } = (await request(app).post("/api/variants").send({ sourceId: "demo-4", kinds: ["reshare"] }).expect(200)).body;
    await idle();
    await request(app).post(`/api/variants/${ids[0]}/queue`).send({ graduation: "MANUAL", caption: "Новая первая строка\n\nДальше как было" }).expect(200);
    const queue = (await request(app).get("/api/trials").expect(200)).body.queue;
    expect(queue[0].request.caption).toBe("Новая первая строка\n\nДальше как было");
  });

  it("keeps an emptied caption empty", async () => {
    const { app, idle, giveSource } = setup();
    await giveSource("demo-4");
    const { ids } = (await request(app).post("/api/variants").send({ sourceId: "demo-4", kinds: ["reshare"] }).expect(200)).body;
    await idle();
    await request(app).post(`/api/variants/${ids[0]}/queue`).send({ graduation: "MANUAL", caption: "" }).expect(200);
    expect((await request(app).get("/api/trials").expect(200)).body.queue[0].request.caption).toBe("");
  });

  it("deletes a variant with its file, or without it when the file is already gone", async () => {
    const { app, ctx, idle, giveSource } = setup();
    await giveSource("demo-4");
    const { ids } = (await request(app).post("/api/variants").send({ sourceId: "demo-4", kinds: ["pacing"] }).expect(200)).body;
    await idle();
    const file = join(ctx.uploadsDir, (await list(app)).variants[0]!.file!);
    expect((await request(app).delete(`/api/variants/${ids[0]}`).expect(200)).body).toEqual({ ok: true });
    expect(existsSync(file)).toBe(false);
    expect((await list(app)).variants).toEqual([]);
    await request(app).delete(`/api/variants/${ids[0]}`).expect(400);
    const again = (await request(app).post("/api/variants").send({ sourceId: "demo-4", kinds: ["pacing"] }).expect(200)).body;
    expect(again).toEqual({ ok: true, ids: [expect.any(Number)] });
    await idle();
    rmSync(join(ctx.uploadsDir, (await list(app)).variants[0]!.file!));
    await request(app).delete(`/api/variants/${again.ids[0]}`).expect(200);
  });

  it("picks reels on its own, skipping skip words, used reels and reels without video", async () => {
    const { app, idle, giveSource } = setup();
    await request(app).put("/api/variants/settings").send({ skipWords: [" "] }).expect(400);
    await request(app).post("/api/variants/auto").send({ count: 0 }).expect(400);
    expect((await request(app).put("/api/variants/settings").send({ skipWords: ["сетап"] }).expect(200)).body).toEqual({ ok: true });
    expect((await list(app)).skipWords).toEqual(["сетап"]);
    for (const id of ["demo-4", "demo-5", "demo-8"]) expect((await giveSource(id)).body).toEqual({ ok: true });
    const fresh = (await list(app)).candidates.filter((c) => !c.used);
    const first = (await request(app).post("/api/variants/auto").send({ count: 5 }).expect(200)).body;
    expect(first).toEqual({ ok: true, ids: expect.any(Array), skipped: fresh.filter((c) => !c.sourceReady).length });
    await idle();
    const sources = new Set((await list(app)).variants.map((v) => v.sourceId));
    expect([...sources].sort()).toEqual(["demo-5", "demo-8"]);
    expect(first.skipped).toBeGreaterThan(0);
    expect((await request(app).post("/api/variants/auto").send({ count: 5 }).expect(200)).body.ids).toEqual([]);
  });
});

describe("Reels AI", () => {
  const giveAll = (dir: string) => {
    mkdirSync(join(dir, "sources"), { recursive: true });
    for (let i = 1; i <= 36; i++) writeFileSync(join(dir, "sources", `demo-${i}.mp4`), "clip");
  };

  it("has Claude look at frames of the best, middle and worst reels, then compare them", async () => {
    const { app, ctx, dir, asked } = setup();
    giveAll(dir);
    expect((await request(app).post("/api/analytics/reels-ai/run").expect(202)).body).toEqual({ ok: true });
    await request(app).post("/api/analytics/reels-ai/run").expect(400);
    await (app.locals.reelsAi as { idle(): Promise<void> }).idle();
    const body = (await request(app).get("/api/analytics/reels-ai").expect(200)).body;
    expect(body).toMatchObject({ running: false, done: 10, total: 10 });
    const { rows } = await reelRows(ctx);
    const top = body.picks[0].row as { views: number };
    expect(asked[0]!.prompt).toContain(`${top.views} просмотров, ×${(top.views / median(rows.flatMap((r) => (r.views === null ? [] : [r.views])))!).toFixed(1)} от медианы аккаунта`);
    expect(body.picks.map((p: { group: string }) => p.group)).toEqual(["top", "top", "top", "middle", "middle", "middle", "bottom", "bottom", "bottom"]);
    expect(body.picks.every((p: { analysis: { hookScore: number } | null }) => p.analysis?.hookScore === 7)).toBe(true);
    expect(body.summary).toEqual({ working: ["вид сверху"], notWorking: ["долгое начало"], next: ["снимать кратеры"] });
    expect(body.errors).toEqual([]);
    expect(asked.filter((a) => a.prompt.includes('"hookScore"'))).toHaveLength(9);
    expect(asked[0]!.prompt).toContain("f09.jpg");
    expect(asked[0]!.prompt).toContain("Измерено: 3 плана, средний 6.7 с, самый длинный 8 с, первая склейка на 6 с; речь не проверялась.");

    // Nothing changed: no reel is analysed again and the comparison is not asked again either.
    const before = asked.length;
    await request(app).post("/api/analytics/reels-ai/run").expect(202);
    await (app.locals.reelsAi as { idle(): Promise<void> }).idle();
    expect(asked.slice(before)).toEqual([]);
    expect((await request(app).get("/api/analytics/reels-ai").expect(200)).body.summary).toEqual({ working: ["вид сверху"], notWorking: ["долгое начало"], next: ["снимать кратеры"] });

    // A week later the reels are analysed again, so the comparison is redone.
    clock = new Date(now.getTime() + 7 * 86_400_000);
    const later = asked.length;
    await request(app).post("/api/analytics/reels-ai/run").expect(202);
    await (app.locals.reelsAi as { idle(): Promise<void> }).idle();
    expect(asked.slice(later).filter((a) => a.prompt.includes('"working"'))).toHaveLength(1);
    expect(asked.slice(later).filter((a) => a.prompt.includes('"hookScore"'))).toHaveLength(9);
  });

  it("reports reels it cannot see instead of guessing", async () => {
    const { app } = setup();
    await request(app).post("/api/analytics/reels-ai/run").expect(202);
    await (app.locals.reelsAi as { idle(): Promise<void> }).idle();
    const body = (await request(app).get("/api/analytics/reels-ai").expect(200)).body;
    expect(body.picks.every((p: { analysis: unknown }) => p.analysis === null)).toBe(true);
    expect(body.errors).toHaveLength(9);
    expect(body.errors.map((e: string) => /^«(.+)»: нет видео и обложки/.exec(e)?.[1])).toEqual(body.picks.map((p: { row: { caption: string } }) => p.row.caption.split("\n")[0]));
    expect(body.summary).toBeNull();
  });

  const measured = async (setupArgs: Parameters<typeof setup>) => {
    const { app, dir, asked } = setup(...setupArgs);
    giveAll(dir);
    await request(app).post("/api/analytics/reels-ai/run").expect(202);
    await (app.locals.reelsAi as { idle(): Promise<void> }).idle();
    return /Измерено: [^\n]+/.exec(asked[0]!.prompt)![0];
  };
  const whisper = { whisperPython: "/venv/python", whisperModel: "/m.bin" };

  it("tells Claude whether the reel has speech: none without a sound track or words, yes with words", async () => {
    const silent = JSON.stringify({ streams: [{ codec_type: "video", width: 1080, height: 1920 }], format: { duration: "20" } });
    expect(await measured([whisper, '[{"start": 0, "end": 1, "text": "Привет"}]', { probe: silent }])).toContain("речи нет");
    expect(await measured([whisper, "[]"])).toContain("речи нет");
    expect(await measured([whisper, '[{"start": 0, "end": 1, "text": "Привет"}]'])).toContain("есть речь");
  });

  it("counts the cuts after the first frame only", async () => {
    const signals = [0, 0.5, 10].map((t, i) => `frame:${i} pts:${i} pts_time:${t}\nlavfi.signalstats.YAVG=60\nlavfi.signalstats.SATAVG=9\nlavfi.signalstats.YDIF=1\nlavfi.scd.time=${t}`).join("\n");
    expect(await measured([undefined, undefined, { signals }])).toContain("Измерено: 3 плана, средний 6.7 с, самый длинный 10 с, первая склейка на 0.5 с");
  });
});
