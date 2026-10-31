// Reels AI: Claude looks at frames of the best, middle and worst reels of 90 days, then compares the groups.
// One question per reel (cached a week) and one for the comparison; it runs in the background.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import type express from "express";
import type { PostRow } from "../domain/analytics.ts";
import { median } from "../domain/metrics.ts";
import {
  frameTimes,
  parseJsonAnswer,
  pickForReview,
  reelAnalysisSchema,
  reelPrompt,
  summaryPrompt,
  summarySchema,
  type Frame,
  type Pick,
  type ReelAnalysis,
  type ReelsSummary,
} from "../domain/reelsai.ts";
import { videoFacts, type VideoFacts } from "../domain/signals.ts";
import type { Post } from "../domain/types.ts";
import { captionEvents } from "../domain/variants.ts";
import type { Context } from "./context.ts";
import { BadRequest } from "./http.ts";
import { hasSource, reelRows, sourceFile } from "./variants.ts";

const PER_GROUP = 3;
const FRAMES = 10;
const FRESH_MS = 7 * 86_400_000;
const SUMMARY_KEY = "reelsAiSummary";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function picksNow(ctx: Context): Promise<{ picks: Pick[]; posts: Map<string, Post>; medianViews: number | null }> {
  const { posts, rows } = await reelRows(ctx);
  const review = rows.map((r: PostRow) => ({ ...r, trial: false }));
  return { picks: pickForReview(review, ctx.now(), PER_GROUP), posts, medianViews: median(rows.flatMap((r) => (r.views === null ? [] : [r.views]))) };
}

/** Whether the reel has speech: null when it cannot be checked. */
async function speechIn(ctx: Context, video: string, hasAudio: boolean, dir: string): Promise<boolean | null> {
  if (!hasAudio) return false;
  const speech = await ctx.media.transcribe(video, dir);
  return speech === null ? null : captionEvents(speech).length > 0;
}

/** Frames of the reel's video with what ffmpeg and whisper measured, or its cover alone when only the cover is at hand. */
async function framesOf(ctx: Context, post: Post, dir: string): Promise<{ frames: Frame[]; facts?: VideoFacts }> {
  if (hasSource(ctx, post)) {
    const video = await sourceFile(ctx, post);
    const info = await ctx.media.probe(video);
    const cuts = (await ctx.media.signals(video)).filter((s) => s.cut && s.t > 0).map((s) => s.t);
    const facts = videoFacts(cuts, info.duration, await speechIn(ctx, video, info.hasAudio, dir));
    return { frames: await ctx.media.frames(video, frameTimes(info.duration, FRAMES), dir), facts };
  }
  if (!post.thumbnailUrl) throw new Error(`«${post.caption.split("\n")[0]}»: нет видео и обложки — загрузите исходник на вкладке Trial Reels`);
  await ctx.media.download(post.thumbnailUrl, join(dir, "cover.jpg"));
  return { frames: [{ file: "cover.jpg", at: 0 }] };
}

class ReelsAiJob {
  running = false;
  done = 0;
  total = 0;
  errors: string[] = [];
  private current: Promise<void> = Promise.resolve();
  private readonly ctx: Context;

  constructor(ctx: Context) {
    this.ctx = ctx;
  }

  start(): void {
    if (this.running) throw new BadRequest("Разбор уже идёт");
    this.running = true;
    this.current = this.run().finally(() => (this.running = false));
  }

  idle(): Promise<void> {
    return this.current;
  }

  private async run(): Promise<void> {
    const { picks, posts, medianViews } = await picksNow(this.ctx);
    const cached = this.ctx.store.analyses();
    const due = picks.filter((p) => !(this.ctx.now().getTime() - (cached.get(p.row.id)?.at.getTime() ?? 0) < FRESH_MS));
    [this.done, this.total, this.errors] = [0, due.length + 1, []];
    for (const pick of due) {
      await this.analyze(pick, posts.get(pick.row.id)!, medianViews).catch((e) => this.errors.push(message(e)));
      this.done++;
    }
    await this.summarize(picks).catch((e) => this.errors.push(message(e)));
    this.done++;
  }

  private async analyze(pick: Pick, post: Post, medianViews: number | null): Promise<void> {
    const work = join(this.ctx.config.dataDir, "work");
    mkdirSync(work, { recursive: true });
    const dir = mkdtempSync(join(work, "ai-"));
    try {
      const { frames, facts } = await framesOf(this.ctx, post, dir);
      const answer = await this.ctx.ask(reelPrompt({ group: pick.group, row: pick.row, medianViews, frames, facts }), dir);
      this.ctx.store.saveAnalysis(post.id, parseJsonAnswer(answer, reelAnalysisSchema), this.ctx.now());
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /** The comparison is asked again only when the reels or their analyses changed since the last one. */
  private async summarize(picks: Pick[]): Promise<void> {
    const analyses = this.ctx.store.analyses();
    const items = picks.flatMap((p) => {
      const a = analyses.get(p.row.id)?.analysis as ReelAnalysis | undefined;
      return a ? [{ group: p.group, caption: p.row.caption, verdict: a.verdict }] : [];
    });
    const basis = JSON.stringify(picks.map((p) => [p.group, p.row.id, analyses.get(p.row.id)?.at.getTime() ?? null]));
    if (!items.length || savedSummary(this.ctx).basis === basis) return;
    const summary = parseJsonAnswer(await this.ctx.ask(summaryPrompt(items), this.ctx.config.dataDir), summarySchema);
    this.ctx.store.setSetting(SUMMARY_KEY, JSON.stringify({ summary, at: this.ctx.now().toISOString(), basis }));
  }
}

/** The last comparison, when it was made, and what it was based on. */
function savedSummary(ctx: Context): { summary: ReelsSummary | null; summaryAt: string | null; basis: string | null } {
  const saved = JSON.parse(ctx.store.getSetting(SUMMARY_KEY) ?? "null") as { summary: ReelsSummary; at: string; basis?: string } | null;
  return saved ? { summary: saved.summary, summaryAt: saved.at, basis: saved.basis ?? null } : { summary: null, summaryAt: null, basis: null };
}

/** The reels under review with what Claude said about each, and the last comparison. */
async function reviewState(ctx: Context) {
  const { picks, posts } = await picksNow(ctx);
  const analyses = ctx.store.analyses();
  const view = (p: Pick) => ({ group: p.group, row: p.row, thumbnailUrl: posts.get(p.row.id)?.thumbnailUrl ?? null, analysis: analyses.get(p.row.id)?.analysis ?? null });
  const { summary, summaryAt } = savedSummary(ctx);
  return { picks: picks.map(view), summary, summaryAt };
}

export function registerReelsAiRoutes(app: express.Express, ctx: Context): void {
  const job = new ReelsAiJob(ctx);
  app.locals.reelsAi = job;

  app.get("/api/analytics/reels-ai", async (_req, res) => {
    res.json({ running: job.running, done: job.done, total: job.total, errors: job.errors, ...(await reviewState(ctx)) });
  });

  app.post("/api/analytics/reels-ai/run", (_req, res) => {
    job.start();
    res.status(202).json({ ok: true });
  });
}
