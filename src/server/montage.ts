// Montage: a reel built from an edit list (data/montage/<name>/edl.tsv) as a background job. Each piece is cut
// once into a lossless intermediate kept in the project's cache; the reel is encoded once into out/.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, resolve, sep } from "node:path";
import type express from "express";
import { z } from "zod";
import {
  coverLength, cropFilter, intermediateArgs, intermediateKey, layout, masterArgs, montageList, nextMaster, parseEdl, parseOverlays,
  steadyStretches, totalFrames, type Codec, type Edl, type Overlay, type Shot,
} from "../domain/montage.ts";
import { clipPath, footageFolders } from "./cuts.ts";
import type { Context } from "./context.ts";
import { asBadRequest, BadRequest } from "./http.ts";

const NAME = /^[\w.-]+$/;
const OUT = "out";

type State = "idle" | "cutting" | "encoding" | "done" | "failed";

interface Plan {
  name: string;
  dir: string;
  edl: Edl;
  shots: Shot[];
  overlays: Overlay[];
  sources: string[];
  codec: Codec;
}

const montageRoot = (ctx: Context) => join(ctx.config.dataDir, "montage");

function projectDir(ctx: Context, name: string): string {
  const dir = join(montageRoot(ctx), name);
  if (!NAME.test(name) || !existsSync(join(dir, "edl.tsv"))) throw new BadRequest(`Нет монтажа ${name}`);
  return dir;
}

/** A file of the project itself (the track, a text image); nothing outside its folder. */
function ownFile(dir: string, file: string): string {
  const path = resolve(dir, file);
  if (!path.startsWith(resolve(dir) + sep) || !existsSync(path)) throw new BadRequest(`Нет файла ${file} в папке монтажа`);
  return path;
}

/** A clip by name or path, found in the project, the uploads or the footage folders, and only there. */
function sourceFile(ctx: Context, dir: string, source: string): string {
  const name = basename(source);
  const candidates = isAbsolute(source) ? [source] : [dir, ctx.uploadsDir, ...footageFolders(ctx)].map((d) => join(d, source));
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new BadRequest(`Не нашёл ${name} в папке монтажа, загрузках и папках с исходниками`);
  return realpathSync(found).startsWith(realpathSync(dir) + sep) ? found : clipPath(ctx, found);
}

function plan(ctx: Context, name: string, codec: Codec): Plan {
  const dir = projectDir(ctx, name);
  const edl = asBadRequest(() => parseEdl(readFileSync(join(dir, "edl.tsv"), "utf8")));
  const shots = layout(edl);
  const overlayFile = join(dir, "overlays.tsv");
  const overlays = existsSync(overlayFile) ? asBadRequest(() => parseOverlays(readFileSync(overlayFile, "utf8"), shots)) : [];
  for (const o of overlays) o.image = ownFile(dir, o.image);
  if (edl.audio) edl.audio = ownFile(dir, edl.audio);
  return { name, dir, edl, shots, overlays, sources: edl.rows.map((r) => sourceFile(ctx, dir, r.source)), codec };
}

/** One montage at a time, and what became of the last one. */
class Montages {
  private readonly ctx: Context;
  private state: State = "idle";
  private project: string | null = null;
  private progress = { cut: 0, reused: 0, total: 0 };
  private out: string | null = null;
  private error: string | null = null;
  private running: Promise<void> = Promise.resolve();

  constructor(ctx: Context) {
    this.ctx = ctx;
  }

  get busy(): boolean {
    return this.state === "cutting" || this.state === "encoding";
  }

  status() {
    return { state: this.state, project: this.project, ...this.progress, out: this.out, error: this.error };
  }

  idle(): Promise<void> {
    return this.running;
  }

  start(p: Plan): void {
    [this.state, this.project, this.out, this.error] = ["cutting", p.name, null, null];
    this.progress = { cut: 0, reused: 0, total: p.shots.length };
    this.running = this.build(p).catch((e: unknown) => {
      [this.state, this.error] = ["failed", e instanceof Error ? e.message : String(e)];
    });
  }

  private async build(p: Plan): Promise<void> {
    const encoders = await this.ctx.media.encoders();
    const cache = join(p.dir, "cache", "clips");
    mkdirSync(cache, { recursive: true });
    const pieces: { file: string; frames: number }[] = [];
    for (const [i, shot] of p.shots.entries()) pieces.push({ file: await this.piece(p, shot, p.sources[i]!, cache, encoders), frames: shot.frames });
    this.state = "encoding";
    writeFileSync(join(cache, "list.txt"), montageList(pieces, p.edl.fps));
    mkdirSync(join(p.dir, OUT), { recursive: true });
    const out = join(p.dir, OUT, nextMaster(p.name, readdirSync(join(p.dir, OUT))));
    const frames = totalFrames(p.shots);
    const audio = p.edl.audio ? { file: p.edl.audio, start: p.edl.audioStart } : null;
    await this.ctx.media.render(masterArgs({ list: join(cache, "list.txt"), frames, fps: p.edl.fps, overlays: p.overlays, audio, codec: p.codec, encoders, out }));
    const made = await this.ctx.media.frameCount(out);
    if (made !== frames) throw new Error(`В рилсе ${made} кадров вместо ${frames}`);
    [this.state, this.out] = ["done", basename(out)];
  }

  /** The piece's intermediate: from the cache when it was cut before, else cut now (to a temporary name first). */
  private async piece(p: Plan, shot: Shot, src: string, cache: string, encoders: Set<string>): Promise<string> {
    const length = coverLength(shot.frames, p.edl.fps);
    const file = join(cache, `${intermediateKey(src, statSync(src).size, shot.row.at, shot.row.cropX, length)}.mov`);
    if (existsSync(file)) {
      this.progress.reused++;
      return file;
    }
    const size = await this.ctx.media.displaySize(src);
    const part = `${file}.part.mov`;
    await this.ctx.media.render(intermediateArgs(src, shot.row.at, length, cropFilter(size.width, size.height, shot.row.cropX), p.edl.fps, encoders, part));
    renameSync(part, file);
    this.progress.cut++;
    return file;
  }
}

function projects(ctx: Context) {
  const root = montageRoot(ctx);
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((n) => NAME.test(n) && existsSync(join(root, n, "edl.tsv")))
    .map((name) => {
      const masters = existsSync(join(root, name, OUT)) ? readdirSync(join(root, name, OUT)).filter((f) => f.endsWith(".mp4")) : [];
      return { name, masters };
    });
}

export function registerMontageRoutes(app: express.Express, ctx: Context): void {
  const montages = new Montages(ctx);
  app.locals.montages = montages;

  app.get("/api/montage", (_req, res) => {
    res.json({ projects: projects(ctx), job: montages.status() });
  });

  app.post("/api/montage/:name/render", (req, res) => {
    const { codec } = asBadRequest(() => z.object({ codec: z.enum(["h264", "hevc"]).default("h264") }).parse(req.body ?? {}));
    if (montages.busy) {
      res.status(409).json({ error: "Уже идёт монтаж, дождитесь его конца" });
      return;
    }
    const p = plan(ctx, String(req.params.name), codec);
    montages.start(p);
    res.status(202).json({ ok: true, frames: totalFrames(p.shots), seconds: totalFrames(p.shots) / p.edl.fps });
  });

  app.get("/api/montage/:name/render", (_req, res) => {
    res.json(montages.status());
  });

  app.post("/api/montage/shots", async (req, res) => {
    const body = asBadRequest(() => z.object({ path: z.string(), length: z.number().min(0.5).max(30).default(1) }).parse(req.body));
    if (!ctx.media.canMeasureShots) throw new BadRequest("Не установлен OpenCV: см. README, раздел про монтаж");
    const clip = clipPath(ctx, body.path);
    const work = join(ctx.config.dataDir, "work");
    mkdirSync(work, { recursive: true });
    // A folder of its own: two clips measured at once must not read each other's small copy.
    const dir = mkdtempSync(join(work, "shots-"));
    try {
      const stats = (await ctx.media.shots(clip, dir))!;
      res.json({ stats, steady: steadyStretches(stats, body.length) });
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
}
