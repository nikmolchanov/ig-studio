import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { describe, expect, it } from "vitest";
import type { Exec } from "../src/media/exec.ts";
import { createApp } from "../src/server/app.ts";
import { createContext } from "../src/server/context.ts";

const ENCODERS = " V....D h264_videotoolbox  VT\n V....D prores_videotoolbox  VT\n V..... libx264  x264\n";
const size = (w: number, h: number) => JSON.stringify({ streams: [{ codec_type: "video", width: w, height: h }] });

interface Options {
  frames?: (out: string) => number;
  /** A render that waits for this, to catch a second request mid-way. */
  gate?: Promise<void>;
  opencv?: boolean;
}

function setup(opts: Options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ig-montage-"));
  const footage = realpathSync(mkdtempSync(join(tmpdir(), "ig-footage-")));
  const runs: [string, string[]][] = [];
  let expected = 246;
  const exec: Exec = async (bin, args) => {
    runs.push([bin, args]);
    if (bin === "ffmpeg" && args.includes("-encoders")) return { stdout: ENCODERS, stderr: "" };
    if (bin === "ffprobe" && args.includes("-count_packets")) return { stdout: `${opts.frames?.(args.at(-1)!) ?? expected}\n`, stderr: "" };
    if (bin === "ffprobe") return { stdout: args.at(-1)!.includes("wide") ? size(3840, 2160) : size(2160, 3840), stderr: "" };
    if (bin === "ffmpeg") {
      await opts.gate;
      writeFileSync(args.at(-1)!, "video");
    }
    if (bin === "/opencv/python") return { stdout: JSON.stringify([0, 0.5, 1, 1.5].map((t) => ({ t, rotation: t === 1 ? 3 : 0.2, motion: 0.4, cut: false }))), stderr: "" };
    return { stdout: "", stderr: "" };
  };
  const ctx = createContext({
    dataDir: dir,
    dbPath: ":memory:",
    pluginDir: join(import.meta.dirname, "../vendor/instagram-agent"),
    voicePath: join(dir, "voice.md"),
    claudeBin: "claude",
    exec,
    tools: { whisperPython: null, whisperModel: null, rhythmPython: null, losslessCut: null, shotsPython: opts.opencv ? "/opencv/python" : null },
  });
  for (const f of ["wide.mp4", "tall.mp4", "end.mp4"]) writeFileSync(join(footage, f), `clip ${f}`);
  const project = join(dir, "montage", "itogi");
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, "track.mp3"), "music");
  writeFileSync(join(project, "hook.png"), "png");
  writeFileSync(join(project, "own.mp4"), "own clip");
  const edl = (rows: string[]) => writeFileSync(join(project, "edl.tsv"), ["# fps=30 unit_frames=28.5375 lead_frames=132 audio=track.mp3 audio_start=61", ...rows, ""].join("\n"));
  edl(["00\thook\town.mp4\t0.9\t1", "01\ttanzania\twide.mp4\t125.25\t1\t0.3", "02\tspain\ttall.mp4\t28\t2", "03\tdenmark\tend.mp4\t2\t1"]);
  writeFileSync(join(project, "overlays.tsv"), "hook.png\t0\tc00e\t0.3\t0.45\n");
  const app = createApp(ctx);
  const idle = () => (app.locals.montages as { idle(): Promise<void> }).idle();
  const useFootage = () => request(app).put("/api/cuts/folders").send({ folders: [footage] }).expect(200);
  const status = async () => (await request(app).get("/api/montage/itogi/render").expect(200)).body as Record<string, unknown>;
  const render = async () => {
    await request(app).post("/api/montage/itogi/render").send({}).expect(202);
    await idle();
    return status();
  };
  const reelOf = (frames: number) => (expected = frames);
  return { app, dir, footage, project, runs, idle, useFootage, status, render, edl, reelOf };
}

const cuts = (runs: [string, string[]][]) => runs.filter(([bin, args]) => bin === "ffmpeg" && args.at(-1)!.endsWith(".part.mov"));

describe("montage routes", () => {
  it("MON-07 renders in the background: cuts each piece, encodes the reel once and checks its frames", async () => {
    const s = setup();
    await s.useFootage();
    const started = await request(s.app).post("/api/montage/itogi/render").send({}).expect(202);
    expect(started.body).toEqual({ ok: true, frames: 246, seconds: 8.2 });
    await s.idle();
    expect(await s.status()).toEqual({ state: "done", project: "itogi", cut: 4, reused: 0, total: 4, out: "itogi_4k_v1.mp4", error: null });
    expect(existsSync(join(s.project, "out", "itogi_4k_v1.mp4"))).toBe(true);
    const masters = s.runs.filter(([bin, args]) => bin === "ffmpeg" && args.includes("concat"));
    expect(masters).toHaveLength(1);
    expect(masters[0]![1]).toContain("h264_videotoolbox");
    expect(masters[0]![1]).toContain(join(s.project, "track.mp3"));
    expect(masters[0]![1]).toContain(join(s.project, "hook.png"));
    expect(readFileSync(join(s.project, "cache", "clips", "list.txt"), "utf8").match(/outpoint/g)).toHaveLength(4);
  });

  it("MON-03 MON-04 cuts lossless ProRes, a landscape clip cropped around its centre", async () => {
    const s = setup();
    await s.useFootage();
    await s.render();
    const [hook, wide] = cuts(s.runs).map(([, args]) => args);
    expect(hook).toContain("prores_videotoolbox");
    expect(hook![hook!.indexOf("-vf") + 1]).toBe("scale=2160:3840:flags=lanczos,setsar=1,setpts=PTS-STARTPTS,fps=30");
    expect(wide![wide!.indexOf("-vf") + 1]).toBe("crop=1216:2160:544:0,scale=2160:3840:flags=lanczos,setsar=1,setpts=PTS-STARTPTS,fps=30");
    expect(wide).toContain(join(s.footage, "wide.mp4"));
  });

  it("MON-02 reuses every piece on the next render and after a row moves along the grid", async () => {
    const s = setup();
    await s.useFootage();
    await s.render();
    expect(await s.render()).toMatchObject({ state: "done", cut: 0, reused: 4, out: "itogi_4k_v2.mp4" });
    s.reelOf(275);
    s.edl(["00\thook\town.mp4\t0.9\t1", "01\tnew\ttall.mp4\t5\t1", "02\ttanzania\twide.mp4\t125.25\t1\t0.3", "03\tspain\ttall.mp4\t28\t2", "04\tdenmark\tend.mp4\t2\t1"]);
    expect(await s.render()).toMatchObject({ cut: 1, reused: 4, out: "itogi_4k_v3.mp4" });
  });

  it("MON-07 fails a reel whose frames do not add up, and says so", async () => {
    const s = setup({ frames: () => 245 });
    await s.useFootage();
    expect(await s.render()).toMatchObject({ state: "failed", error: "В рилсе 245 кадров вместо 246" });
  });

  it("MON-07 runs one montage at a time", async () => {
    let open!: () => void;
    const s = setup({ gate: new Promise((r) => (open = r)) });
    await s.useFootage();
    await request(s.app).post("/api/montage/itogi/render").send({}).expect(202);
    expect((await s.status()).state).toBe("cutting");
    expect((await request(s.app).post("/api/montage/itogi/render").send({}).expect(409)).body.error).toContain("Уже идёт");
    open();
    await s.idle();
    expect((await s.status()).state).toBe("done");
  });

  it("MON-05 encodes HEVC when asked, and refuses another codec", async () => {
    const s = setup();
    await s.useFootage();
    await request(s.app).post("/api/montage/itogi/render").send({ codec: "hevc" }).expect(202);
    await s.idle();
    const master = s.runs.find(([bin, args]) => bin === "ffmpeg" && args.includes("concat"))![1];
    expect(master).toContain("libx265");
    await request(s.app).post("/api/montage/itogi/render").send({ codec: "av1" }).expect(400);
  });

  it("refuses clips outside the project, the uploads and the footage folders, and files outside the project", async () => {
    const s = setup();
    expect((await request(s.app).post("/api/montage/itogi/render").send({}).expect(400)).body.error).toContain("wide.mp4");
    await s.useFootage();
    const outside = join(mkdtempSync(join(tmpdir(), "ig-elsewhere-")), "secret.mp4");
    writeFileSync(outside, "x");
    s.edl([`00\thook\t${outside}\t0\t1`]);
    await request(s.app).post("/api/montage/itogi/render").send({}).expect(400);
    s.edl(["00\thook\town.mp4\t0\t1"]);
    // The file is there, so only the check of its place can refuse it.
    writeFileSync(join(s.dir, "voice.md"), "voice");
    writeFileSync(join(s.project, "overlays.tsv"), "../../voice.md\t0\tc00e\n");
    expect((await request(s.app).post("/api/montage/itogi/render").send({}).expect(400)).body.error).toContain("voice.md");
    writeFileSync(join(s.project, "overlays.tsv"), "gone.png\t0\tc00e\n");
    expect((await request(s.app).post("/api/montage/itogi/render").send({}).expect(400)).body.error).toContain("gone.png");
    writeFileSync(join(s.project, "overlays.tsv"), "");
    writeFileSync(join(s.project, "edl.tsv"), "# unit_frames=30 audio=../track.mp3\n00\th\town.mp4\t0\t1\n");
    await request(s.app).post("/api/montage/itogi/render").send({}).expect(400);
    writeFileSync(join(s.project, "edl.tsv"), "00\th\town.mp4\t0\t1\n");
    expect((await request(s.app).post("/api/montage/itogi/render").send({}).expect(400)).body.error).toContain("unit_frames");
    expect((await request(s.app).post("/api/montage/nope/render").send({}).expect(400)).body.error).toBe("Нет монтажа nope");
    mkdirSync(join(s.dir, "montage", "two words"));
    writeFileSync(join(s.dir, "montage", "two words", "edl.tsv"), "# unit_frames=30\n00\th\town.mp4\t0\t1\n");
    expect((await request(s.app).post("/api/montage/two%20words/render").send({}).expect(400)).body.error).toBe("Нет монтажа two words");
    await request(s.app).post("/api/montage/..%2Fx/render").send({}).expect(400);
  });

  it("lists the montages and their masters", async () => {
    const s = setup();
    await s.useFootage();
    mkdirSync(join(s.dir, "montage", "empty"));
    expect((await request(s.app).get("/api/montage").expect(200)).body).toMatchObject({ projects: [{ name: "itogi", masters: [] }], job: { state: "idle" } });
    await s.render();
    expect((await request(s.app).get("/api/montage").expect(200)).body.projects).toEqual([{ name: "itogi", masters: ["itogi_4k_v1.mp4"] }]);
    expect(readdirSync(join(s.project, "cache", "clips")).filter((f) => f.endsWith(".mov"))).toHaveLength(4);
  });

  it("lists nothing before the first montage", async () => {
    const s = setup();
    const empty = createApp(createContext({ dataDir: mkdtempSync(join(tmpdir(), "ig-none-")), dbPath: ":memory:", pluginDir: join(import.meta.dirname, "../vendor/instagram-agent"), voicePath: join(s.dir, "v.md"), claudeBin: "claude" }));
    expect((await request(empty).get("/api/montage").expect(200)).body.projects).toEqual([]);
  });

  it("MON-06 reports how steady a footage clip is, and says when OpenCV is missing", async () => {
    const s = setup({ opencv: true });
    await s.useFootage();
    const res = await request(s.app).post("/api/montage/shots").send({ path: join(s.footage, "wide.mp4"), length: 0.5 }).expect(200);
    expect(res.body.steady).toEqual([{ start: 0, end: 1 }, { start: 1.5, end: 2 }]);
    expect(res.body.stats).toHaveLength(4);
    const whole = await request(s.app).post("/api/montage/shots").send({ path: join(s.footage, "wide.mp4") }).expect(200);
    expect(whole.body.steady).toEqual([{ start: 0, end: 1 }]);
    const none = setup();
    await none.useFootage();
    expect((await request(none.app).post("/api/montage/shots").send({ path: join(none.footage, "wide.mp4") }).expect(400)).body.error).toContain("OpenCV");
  });

  it("MON-06 measures two clips at once without mixing them up, and leaves no copies behind", async () => {
    const s = setup({ opencv: true });
    await s.useFootage();
    const measure = (clip: string) => request(s.app).post("/api/montage/shots").send({ path: join(s.footage, clip) }).expect(200);
    await Promise.all([measure("wide.mp4"), measure("tall.mp4")]);
    const copies = s.runs.filter(([bin, args]) => bin === "ffmpeg" && args.at(-1)!.endsWith("shots.mp4")).map(([, args]) => args.at(-1));
    expect(new Set(copies).size).toBe(2);
    expect(readdirSync(join(s.dir, "work"))).toEqual([]);
  });
});
