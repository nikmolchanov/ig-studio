// Trial variants of old reels: pick a reel, make a new hook, pace, sound, subtitles or a reshare,
// check it, then put it in the trial queue. Rendering runs in the background, one variant at a time.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import type express from "express";
import type multer from "multer";
import { z } from "zod";
import { postRows, type PostRow } from "../domain/analytics.ts";
import { median } from "../domain/metrics.ts";
import { hookChoiceSchema, hookPrompt, parseJsonAnswer } from "../domain/reelsai.ts";
import { bestStart, rhythmNote } from "../domain/rhythm.ts";
import { hookCandidates } from "../domain/signals.ts";
import type { Post } from "../domain/types.ts";
import {
  pickCandidates,
  renderPlan,
  subtitlePlan,
  suggestKinds,
  VARIANT_KINDS,
  type MediaInfo,
  type RenderInput,
  type TextImage,
} from "../domain/variants.ts";
import type { Variant } from "../store/store.ts";
import type { Context } from "./context.ts";
import { asBadRequest, BadRequest } from "./http.ts";
import { audioDir, trackRhythm } from "./rhythm.ts";
import { scheduleTrials } from "./trials.ts";

const POSTS = 100;
const CANDIDATES = 24;
/** Claude sees the most promising moments only, measured by ffmpeg, instead of a frame every second. */
const HOOK_CANDIDATES = 8;
const HOOK_SECOND_LOOK = 1.5;
const SAFE_NAME = /^[\w.-]+$/;

const dirs = (ctx: Context) => ({
  sources: join(ctx.config.dataDir, "sources"),
  audio: audioDir(ctx),
  work: join(ctx.config.dataDir, "work"),
});

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The reel's own video: uploaded by the user, or downloaded once from Instagram when it gives a link. */
export async function sourceFile(ctx: Context, post: Pick<Post, "id" | "mediaUrl">): Promise<string> {
  const { sources } = dirs(ctx);
  const file = join(sources, `${post.id}.mp4`);
  if (existsSync(file)) return file;
  if (!post.mediaUrl) throw new Error("Instagram не отдаёт видео этого рилса (обычно из-за музыки из библиотеки). Загрузите исходный файл.");
  mkdirSync(sources, { recursive: true });
  await ctx.media.download(post.mediaUrl, file);
  return file;
}

export const hasSource = (ctx: Context, post: Pick<Post, "id" | "mediaUrl">) => post.mediaUrl !== null || existsSync(join(dirs(ctx).sources, `${post.id}.mp4`));

/** The account's reels with their numbers, newest first; trial reels left out. */
export async function reelRows(ctx: Context): Promise<{ posts: Map<string, Post>; rows: PostRow[] }> {
  const posts = (await ctx.source().posts(POSTS)).filter((p) => p.surface === "REELS" && p.sharedToFeed !== false);
  return { posts: new Map(posts.map((p) => [p.id, p])), rows: postRows(posts, await ctx.insights(posts)) };
}

interface Step {
  extra: Partial<RenderInput>;
  note: string;
}

interface Job {
  variant: Variant;
  src: string;
  info: MediaInfo;
  dir: string;
}

/** Claude's pick among the candidate moments, measured by ffmpeg. */
async function pickHook(ctx: Context, { variant, src, info, dir }: Job): Promise<{ start: number; reason: string }> {
  const candidates = hookCandidates(await ctx.media.signals(src), info.duration, HOOK_CANDIDATES);
  if (!candidates.length) throw new Error("Ролик слишком короткий, чтобы переставить начало");
  // Two frames per candidate: where it starts and a moment later, so Claude sees the movement.
  const times = candidates.flatMap((t) => [t, t + HOOK_SECOND_LOOK].filter((x) => x < info.duration));
  const frames = await ctx.media.frames(src, times, dir);
  return parseJsonAnswer(await ctx.ask(hookPrompt(variant.sourceCaption, frames), dir), hookChoiceSchema);
}

/** The opening is picked once per reel video; another hook variant of it reuses the pick. */
async function hookStep(ctx: Context, job: Job): Promise<Step> {
  const id = job.variant.sourceId;
  const choice = ctx.store.hookChoice(id) ?? (await pickHook(ctx, job));
  ctx.store.saveHookChoice(id, choice);
  return { extra: { hookStart: choice.start }, note: `Начало с ${choice.start} с: ${choice.reason}` };
}

/** Reels whose picture is a 16:9 frame turned 90° clockwise (the viewer turns the phone); set per reel by the user. */
function rotatedSources(ctx: Context): Set<string> {
  return new Set(z.array(z.string()).catch([]).parse(JSON.parse(ctx.store.getSetting("rotatedSources") ?? "[]")));
}

function setRotated(ctx: Context, id: string, rotated: boolean): void {
  const ids = rotatedSources(ctx);
  if (rotated) ids.add(id);
  else ids.delete(id);
  ctx.store.setSetting("rotatedSources", JSON.stringify([...ids]));
}

async function subtitleStep(ctx: Context, { variant, src, info, dir }: Job): Promise<Step> {
  const speech = info.hasAudio ? await ctx.media.transcribe(src, dir) : null;
  const plan = subtitlePlan(speech, variant.sourceCaption, info.duration, { canTranscribe: ctx.media.canTranscribe, hasAudio: info.hasAudio });
  const rotated = rotatedSources(ctx).has(variant.sourceId);
  const texts: TextImage[] = [];
  for (const [i, e] of plan.events.entries()) {
    const file = join(dir, `t${i}.png`);
    // On a turned picture a line runs along the frame's height, so the image is as wide as that.
    await ctx.media.textImage(e.text, e.style, file, rotated ? info.height : info.width);
    texts.push({ file, start: e.start, end: e.end, style: e.style });
  }
  return { extra: { texts, rotated }, note: rotated ? `${plan.note}, текст повёрнут вместе с картинкой` : plan.note };
}

/** The new track starts where librosa's rhythm says: on the drop, with the reel's own cuts on beats. */
async function audioStep(ctx: Context, { variant, src, info }: Job): Promise<Step> {
  const name = variant.audio ?? "";
  const rhythm = await trackRhythm(ctx, name);
  const cuts = rhythm ? (await ctx.media.signals(src)).filter((s) => s.cut).map((s) => s.t) : [];
  const measured = rhythm && { tempo: rhythm.tempo, start: bestStart(rhythm, info.duration, cuts) };
  return { extra: { audio: join(dirs(ctx).audio, name), audioStart: measured?.start.at }, note: rhythmNote(name, measured) };
}

const STEPS: Record<Variant["kind"], (ctx: Context, job: Job) => Promise<Step>> = {
  hook: hookStep,
  subtitle: subtitleStep,
  pacing: async () => ({ extra: {}, note: "Ускорено на 15%" }),
  reshare: async () => ({ extra: {}, note: "Ролик на размытом фоне — Instagram не примет его за дубликат" }),
  audio: audioStep,
};

async function makeVariant(ctx: Context, variant: Variant): Promise<{ file: string; note: string }> {
  const post = (await ctx.source().posts(POSTS)).find((p) => p.id === variant.sourceId) ?? { id: variant.sourceId, mediaUrl: null };
  const src = await sourceFile(ctx, post);
  const info = await ctx.media.probe(src);
  mkdirSync(dirs(ctx).work, { recursive: true });
  const dir = mkdtempSync(join(dirs(ctx).work, `v${variant.id}-`));
  try {
    const step = await STEPS[variant.kind](ctx, { variant, src, info, dir });
    const out = join(ctx.uploadsDir, `variant-${variant.id}-${variant.kind}.mp4`);
    await ctx.media.render(renderPlan({ kind: variant.kind, input: src, out, info, ...step.extra }));
    return { file: basename(out), note: step.note };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Makes variants one after another, so two ffmpeg runs never compete for the machine. */
class VariantWorker {
  private chain: Promise<void> = Promise.resolve();
  private readonly ctx: Context;

  constructor(ctx: Context) {
    this.ctx = ctx;
  }

  add(id: number): void {
    this.chain = this.chain.then(() => this.make(id));
  }

  idle(): Promise<void> {
    return this.chain;
  }

  private async make(id: number): Promise<void> {
    const variant = this.ctx.store.variant(id);
    if (!variant) return;
    this.ctx.store.setVariant(id, { status: "rendering" });
    try {
      this.ctx.store.setVariant(id, { status: "ready", ...(await makeVariant(this.ctx, variant)) });
    } catch (e) {
      this.ctx.store.setVariant(id, { status: "failed", error: message(e) });
    }
  }
}

const createSchema = z.object({
  sourceId: z.string().regex(SAFE_NAME),
  kinds: z.array(z.enum(VARIANT_KINDS)).min(1),
  audio: z.string().optional(),
  /** The picture is a 16:9 frame turned 90° clockwise; remembered for the reel. */
  rotated: z.boolean().optional(),
});

function skipWords(ctx: Context): string[] {
  return z.array(z.string()).catch([]).parse(JSON.parse(ctx.store.getSetting("variantSkipWords") ?? "[]"));
}

function audioLibrary(ctx: Context): string[] {
  const { audio } = dirs(ctx);
  return existsSync(audio) ? readdirSync(audio).filter((f) => SAFE_NAME.test(f) && !f.startsWith(".")).sort() : [];
}

/** Reels worth a variant, with what suits each and whether its video is at hand. */
async function candidates(ctx: Context) {
  const { posts, rows } = await reelRows(ctx);
  const mature = rows.filter((r) => r.views !== null);
  const normal = { skipRate: median(rows.flatMap((r) => (r.skipRate === null ? [] : [r.skipRate]))), views: median(mature.map((r) => r.views!)) };
  const used = ctx.store.variantSources();
  const turned = rotatedSources(ctx);
  const hasAudio = audioLibrary(ctx).length > 0;
  const picked = pickCandidates(
    rows.map((r) => ({ id: r.id, caption: r.caption, postedAt: r.postedAt, multiple: r.views !== null && normal.views ? r.views / normal.views : null, trial: false })),
    { used: new Set(), skipWords: skipWords(ctx), count: CANDIDATES, now: ctx.now() },
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  return picked.map((c) => {
    const r = byId.get(c.id)!;
    const post = posts.get(c.id)!;
    const suggestions = suggestKinds(r, normal, hasAudio);
    return {
      ...c,
      permalink: r.permalink,
      thumbnailUrl: post.thumbnailUrl,
      views: r.views,
      skipRate: r.skipRate,
      avgWatchMs: r.avgWatchMs,
      sourceReady: hasSource(ctx, post),
      used: used.has(c.id),
      rotated: turned.has(c.id),
      suggestions: suggestions.length ? suggestions : [{ kind: "reshare" as const, reason: "Повторный показ на новом фоне." }],
    };
  });
}

function create(ctx: Context, worker: VariantWorker, post: Post, kinds: Variant["kind"][], audio: string | null): number[] {
  return kinds.map((kind) => {
    const id = ctx.store.addVariant({ sourceId: post.id, sourceCaption: post.caption, kind, audio: kind === "audio" ? audio : null }, ctx.now());
    worker.add(id);
    return id;
  });
}

function moveUpload(file: Express.Multer.File | undefined, dir: string, name: string): void {
  if (!file) throw new BadRequest("Файл не передан");
  mkdirSync(dir, { recursive: true });
  renameSync(file.path, join(dir, name));
}

export function registerVariantRoutes(app: express.Express, ctx: Context, upload: multer.Multer): void {
  const worker = new VariantWorker(ctx);
  app.locals.variants = worker;

  app.get("/api/variants", async (_req, res) => {
    res.json({
      tools: { transcribe: ctx.media.canTranscribe, rhythm: ctx.media.canMeasureRhythm },
      candidates: await candidates(ctx),
      audio: audioLibrary(ctx),
      skipWords: skipWords(ctx),
      variants: ctx.store.variants(),
    });
  });

  app.put("/api/variants/settings", (req, res) => {
    const { skipWords: words } = z.object({ skipWords: z.array(z.string().trim().min(1)).max(50) }).parse(req.body);
    ctx.store.setSetting("variantSkipWords", JSON.stringify(words));
    res.json({ ok: true });
  });

  app.post("/api/sources/:id", upload.single("file"), (req, res) => {
    const id = String(req.params.id);
    if (!SAFE_NAME.test(id)) throw new BadRequest("Неверный id рилса");
    moveUpload(req.file, dirs(ctx).sources, `${id}.mp4`);
    // A new video may open differently: the remembered pick no longer applies.
    ctx.store.forgetHookChoice(id);
    res.json({ ok: true });
  });

  app.post("/api/audio", upload.single("file"), (req, res) => {
    const name = basename(req.file?.originalname ?? "").replace(/[^\w.-]/g, "_");
    moveUpload(req.file, dirs(ctx).audio, name);
    res.json({ ok: true, name });
  });

  app.post("/api/variants", async (req, res) => {
    const body = asBadRequest(() => createSchema.parse(req.body));
    const audio = body.kinds.includes("audio") ? body.audio ?? "" : null;
    if (audio !== null && !audioLibrary(ctx).includes(audio)) throw new BadRequest("Выберите трек из библиотеки");
    const post = (await ctx.source().posts(POSTS)).find((p) => p.id === body.sourceId);
    if (!post) throw new BadRequest("Нет такого рилса");
    if (body.rotated !== undefined) setRotated(ctx, post.id, body.rotated);
    res.json({ ok: true, ids: create(ctx, worker, post, body.kinds, audio) });
  });

  app.post("/api/variants/auto", async (req, res) => {
    const { count } = asBadRequest(() => z.object({ count: z.number().int().min(1).max(10) }).parse(req.body));
    const fresh = (await candidates(ctx)).filter((c) => !c.used);
    const ready = fresh.filter((c) => c.sourceReady).slice(0, count);
    const posts = new Map((await ctx.source().posts(POSTS)).map((p) => [p.id, p]));
    const ids = ready.flatMap((c) => create(ctx, worker, posts.get(c.id)!, c.suggestions.map((s) => s.kind).filter((k) => k !== "audio"), null));
    res.json({ ok: true, ids, skipped: fresh.length - fresh.filter((c) => c.sourceReady).length });
  });

  app.post("/api/variants/:id/queue", (req, res) => {
    // The caption may be edited first: a repeat needs its own first line.
    const queueSchema = z.object({ graduation: z.enum(["MANUAL", "SS_PERFORMANCE"]), caption: z.string().max(2200).optional() });
    const { graduation, caption } = asBadRequest(() => queueSchema.parse(req.body));
    const variant = ctx.store.variant(Number(req.params.id));
    if (variant?.status !== "ready" || !variant.file) throw new BadRequest("В очередь можно поставить только готовый вариант");
    const [scheduledId] = scheduleTrials(ctx, [{ videoFile: join(ctx.uploadsDir, variant.file), caption: caption ?? variant.sourceCaption }], graduation);
    ctx.store.setVariant(variant.id, { status: "queued", scheduledId: scheduledId! });
    res.json({ ok: true, scheduledId });
  });

  app.delete("/api/variants/:id", (req, res) => {
    const variant = ctx.store.variant(Number(req.params.id));
    if (!variant || ["queued", "pending", "rendering"].includes(variant.status)) throw new BadRequest("Удалить можно только готовый или неудачный вариант");
    if (variant.file) rmSync(join(ctx.uploadsDir, variant.file), { force: true });
    ctx.store.deleteVariant(variant.id);
    res.json({ ok: true });
  });
}
