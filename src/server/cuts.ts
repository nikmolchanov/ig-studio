// Cutting long footage without re-encoding, the LosslessCut way, from the uploads and the footage folders
// the user named (a copy of the drone's card, say); and handing a clip to the LosslessCut app itself with
// the pieces already marked, taking back what it exports.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, extname, isAbsolute, join, sep } from "node:path";
import type express from "express";
import { z } from "zod";
import { concatArgs, concatList, cutArgs, freeName, instagramMisfit, keyInterval, MAX_SEGMENTS, planCuts, projectFile, type Segment } from "../domain/cuts.ts";
import { bestWindows } from "../domain/signals.ts";
import type { Context } from "./context.ts";
import { asBadRequest, BadRequest } from "./http.ts";

const VIDEO = /\.(mp4|mov|m4v|mkv)$/i;
const MAX_FOLDERS = 10;
/** DJI keeps clips a couple of folders down (DCIM/100MEDIA); deeper is not footage. */
const DEPTH = 3;
const MAX_FILES = 300;
const UPLOADS = "Загрузки";

const segmentsSchema = z.array(z.object({ start: z.number().min(0), end: z.number().positive() })).max(MAX_SEGMENTS);
const pathSchema = z.object({ path: z.string() });

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const expandHome = (p: string) => (p === "~" || p.startsWith("~/") ? join(homedir(), p.slice(1)) : p);
const safeStem = (file: string) => basename(file, extname(file)).replace(/[^\w.-]/g, "_");

export function footageFolders(ctx: Context): string[] {
  return z.array(z.string()).catch([]).parse(JSON.parse(ctx.store.getSetting("footageFolders") ?? "[]"));
}

/** Where a clip may come from, through any links: the uploads and the footage folders. */
function roots(ctx: Context): { path: string; label: string }[] {
  return [{ path: ctx.uploadsDir, label: UPLOADS }, ...footageFolders(ctx).map((f) => ({ path: f, label: f }))]
    .filter((r) => existsSync(r.path))
    .map((r) => ({ ...r, path: realpathSync(r.path) }));
}

/** The real path of a video inside those folders; anything else is refused. */
export function clipPath(ctx: Context, path: unknown): string {
  const real = typeof path === "string" && existsSync(path) ? realpathSync(path) : "";
  const inside = roots(ctx).some((r) => real.startsWith(r.path + sep));
  if (!inside || !VIDEO.test(real) || !statSync(real).isFile()) throw new BadRequest("Этого видео нет в загрузках и папках с исходниками");
  return real;
}

/** Video files under `dir`, skipping hidden ones (exFAT cards are full of macOS's ._ copies). */
function videosIn(dir: string, depth: number): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => !e.name.startsWith("."))
    .flatMap((e) => {
      if (e.isDirectory()) return depth > 1 ? videosIn(join(dir, e.name), depth - 1) : [];
      return e.isFile() && VIDEO.test(e.name) ? [join(dir, e.name)] : [];
    });
}

function clips(ctx: Context) {
  return roots(ctx)
    .flatMap((r) =>
      videosIn(r.path, DEPTH).map((path) => {
        const s = statSync(path);
        return { path, name: basename(path), folder: r.label, size: s.size, mtime: s.mtimeMs };
      }),
    )
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, MAX_FILES);
}

/** A free name in the uploads; reserved at once, so a batch never picks one name twice. */
function namer(ctx: Context): (name: string) => string {
  const taken = new Set(readdirSync(ctx.uploadsDir));
  return (name) => {
    const free = freeName(name, taken);
    taken.add(free);
    return free;
  };
}

async function cutClip(ctx: Context, src: string, segments: Segment[], merge: boolean) {
  const [info, keyframes] = await Promise.all([ctx.media.probe(src), ctx.media.keyframes(src)]);
  const cuts = asBadRequest(() => planCuts(segments, keyframes, info.duration));
  const [stem, ext, name] = [safeStem(src), extname(src).toLowerCase(), namer(ctx)];
  const out = (file: string) => join(ctx.uploadsDir, file);
  if (!merge) {
    const names: string[] = [];
    for (const [i, cut] of cuts.entries()) {
      names.push(name(`cut-${stem}-${i + 1}${ext}`));
      await ctx.media.render(cutArgs(src, cut, out(names.at(-1)!)));
    }
    return { names, cuts };
  }
  const work = join(ctx.config.dataDir, "work");
  mkdirSync(work, { recursive: true });
  const dir = mkdtempSync(join(work, "cut-"));
  try {
    const parts = cuts.map((_, i) => join(dir, `part-${i + 1}${ext}`));
    for (const [i, cut] of cuts.entries()) await ctx.media.render(cutArgs(src, cut, parts[i]!));
    writeFileSync(join(dir, "list.txt"), concatList(parts));
    const glued = name(`cut-${stem}${ext}`);
    await ctx.media.render(concatArgs(join(dir, "list.txt"), out(glued)));
    return { names: [glued], cuts };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

type HandoffState = "idle" | "waiting" | "unlinked" | "done" | "failed";

interface Job {
  /** IG Studio's folder for this clip: a link to it, the project file, and LosslessCut's exports. */
  dir: string;
  source: string;
}

/** One clip at a time handed to LosslessCut, and what came back from it. */
class Handoff {
  private readonly ctx: Context;
  private job: Job | null = null;
  private state: HandoffState = "idle";
  private files: string[] = [];
  private error: string | null = null;
  private watching: Promise<void> = Promise.resolve();

  constructor(ctx: Context) {
    this.ctx = ctx;
  }

  status() {
    return { installed: this.ctx.losslessCut.installed, state: this.state, files: this.files, error: this.error };
  }

  idle(): Promise<void> {
    return this.watching;
  }

  /** Opens the clip in LosslessCut through a link and a project in IG Studio's own folder: the footage stays untouched. */
  async open(source: string, segments: Segment[]): Promise<boolean> {
    const cuts = join(this.ctx.config.dataDir, "cuts");
    mkdirSync(cuts, { recursive: true });
    const job = { dir: mkdtempSync(join(cuts, `${safeStem(source)}-`)), source };
    symlinkSync(source, join(job.dir, basename(source)));
    const project = join(job.dir, `${basename(source, extname(source))}-proj.llc`);
    writeFileSync(project, projectFile(basename(source), segments));
    const linked = await this.ctx.losslessCut.open(project);
    [this.job, this.state, this.files, this.error] = [job, linked ? "waiting" : "unlinked", [], null];
    if (linked) this.watching = this.watch(job);
    return linked;
  }

  private async watch(job: Job): Promise<void> {
    try {
      const paths = await this.ctx.losslessCut.nextExport();
      // A clip opened since then has its own watch.
      if (this.job !== job) return;
      if (paths.length) this.take(job, paths);
      else [this.state, this.error] = ["failed", "LosslessCut не сохранил ни одного файла"];
    } catch (e) {
      [this.state, this.error] = ["failed", `Связь с LosslessCut прервалась: ${message(e)}`];
    }
  }

  /** For LosslessCut open without its API: whatever it exported next to the project. */
  collect(): string[] {
    const job = this.job;
    if (!job) throw new BadRequest("Сначала откройте видео в LosslessCut");
    const found = readdirSync(job.dir).filter((n) => VIDEO.test(n) && n !== basename(job.source));
    if (!found.length) throw new BadRequest("В папке нарезки пока нет файлов из LosslessCut — экспортируйте куски в нём");
    return this.take(job, found.map((n) => join(job.dir, n)));
  }

  /** Moves the exports into the uploads as lc-<clip>-1, -2…; an export saved elsewhere is copied. */
  private take(job: Job, paths: string[]): string[] {
    const name = namer(this.ctx);
    const files = paths.map((p, i) => {
      const file = name(`lc-${safeStem(job.source)}-${i + 1}${extname(p).toLowerCase()}`);
      if (p.startsWith(job.dir + sep)) renameSync(p, join(this.ctx.uploadsDir, file));
      else copyFileSync(p, join(this.ctx.uploadsDir, file));
      return file;
    });
    [this.state, this.files, this.error] = ["done", files, null];
    return files;
  }
}

export function registerCutRoutes(app: express.Express, ctx: Context): void {
  const handoff = new Handoff(ctx);
  app.locals.cuts = handoff;

  app.get("/api/cuts", (_req, res) => {
    res.json({ folders: footageFolders(ctx), files: clips(ctx).map(({ mtime: _, ...c }) => c), losslessCut: handoff.status() });
  });

  app.put("/api/cuts/folders", (req, res) => {
    const { folders } = asBadRequest(() => z.object({ folders: z.array(z.string().trim().min(1)).max(MAX_FOLDERS) }).parse(req.body));
    const paths = folders.map(expandHome);
    for (const p of paths) if (!isAbsolute(p) || !existsSync(p) || !statSync(p).isDirectory()) throw new BadRequest(`Нет такой папки: ${p}`);
    ctx.store.setSetting("footageFolders", JSON.stringify(paths));
    res.json({ ok: true });
  });

  app.get("/api/cuts/info", async (req, res) => {
    const src = clipPath(ctx, req.query.path);
    const [info, keyframes] = await Promise.all([ctx.media.probe(src), ctx.media.keyframes(src)]);
    const size = statSync(src).size;
    res.json({ path: src, name: basename(src), size, ...info, keyframes, keyInterval: keyInterval(keyframes), misfit: instagramMisfit(info.width, size, info.duration) });
  });

  app.get("/api/cuts/video", (req, res) => {
    res.sendFile(clipPath(ctx, req.query.path), { dotfiles: "allow" });
  });

  app.post("/api/cuts/suggest", async (req, res) => {
    const schema = pathSchema.extend({ length: z.number().min(2).max(60), count: z.number().int().min(1).max(10) });
    const body = asBadRequest(() => schema.parse(req.body));
    const src = clipPath(ctx, body.path);
    const { duration } = await ctx.media.probe(src);
    res.json({ segments: bestWindows(await ctx.media.footageSignals(src), duration, body.length, body.count) });
  });

  app.post("/api/cuts", async (req, res) => {
    const body = asBadRequest(() => pathSchema.extend({ segments: segmentsSchema, merge: z.boolean() }).parse(req.body));
    const { names, cuts } = await cutClip(ctx, clipPath(ctx, body.path), body.segments, body.merge);
    res.json({ files: names.map((name) => ({ name, url: `/media/${name}` })), cuts });
  });

  app.post("/api/cuts/losslesscut", async (req, res) => {
    const body = asBadRequest(() => pathSchema.extend({ segments: segmentsSchema }).parse(req.body));
    if (!ctx.losslessCut.installed) throw new BadRequest("LosslessCut не установлен");
    res.json({ ok: true, linked: await handoff.open(clipPath(ctx, body.path), body.segments) });
  });

  app.get("/api/cuts/losslesscut", (_req, res) => {
    res.json(handoff.status());
  });

  app.post("/api/cuts/losslesscut/collect", (_req, res) => {
    res.json({ ok: true, files: handoff.collect() });
  });
}
