// The checks before the queue, against what the account posted and what waits in the app's queue,
// and the hits that want a follow-up while their audience remembers them.
// Queues of other tools and posts made from the phone that have not gone out yet are not visible here.
import type express from "express";
import { z } from "zod";
import { checkPlanned, type CheckWarning, type Known, type Planned } from "../domain/checks.ts";
import { hitsToFollow } from "../domain/followups.ts";
import { rankPosts, type RankedPost } from "../domain/metrics.ts";
import type { ScheduledPost } from "../domain/types.ts";
import type { Context } from "./context.ts";
import { asBadRequest } from "./http.ts";

/** Enough to cover the posts a hook could repeat and the days around now. */
const POSTS = 50;

const checkSchema = z.object({
  caption: z.string().max(2200),
  kind: z.enum(["reel", "image", "carousel"]),
  trial: z.boolean().default(false),
  dueAt: z.iso.datetime({ offset: true }).optional(),
  /** A queued post being checked again, so it does not clash with itself. */
  except: z.number().int().optional(),
});

const waiting = (p: ScheduledPost) => p.state.status === "scheduled" || p.state.status === "publishing";

async function rankedPosts(ctx: Context): Promise<RankedPost[]> {
  const posts = await ctx.source().posts(POSTS);
  return rankPosts(posts, await ctx.insights(posts));
}

/** The account's posts with their multiples, then the app's queue, leaving out the queued post `except`. */
function known(ctx: Context, ranked: RankedPost[], except?: number): Known[] {
  const published = ranked.map((r) => ({ caption: r.post.caption, at: r.post.postedAt, reel: r.post.surface === "REELS", queued: false, multiple: r.multiple }));
  const queued = ctx.scheduler
    .list()
    .filter((p) => waiting(p) && p.id !== except)
    .map((p) => ({ caption: p.request.caption, at: p.dueAt, reel: p.request.kind === "reel", queued: true, multiple: null }));
  return [...published, ...queued];
}

/** A queued post as the checks see it. */
export function plannedOf(p: ScheduledPost): Planned {
  const r = p.request;
  return { caption: r.caption, reel: r.kind === "reel", trial: r.kind === "reel" && r.trial !== null, dueAt: p.dueAt };
}

/** Each queued post with its warnings against everything else. */
export async function withWarnings(ctx: Context, queue: ScheduledPost[]): Promise<(ScheduledPost & { warnings: CheckWarning[] })[]> {
  const ranked = await rankedPosts(ctx);
  return queue.map((p) => ({ ...p, warnings: checkPlanned(plannedOf(p), known(ctx, ranked, p.id)) }));
}

export function registerCheckRoutes(app: express.Express, ctx: Context): void {
  app.post("/api/checks", async (req, res) => {
    const body = asBadRequest(() => checkSchema.parse(req.body));
    const planned: Planned = { caption: body.caption, reel: body.kind === "reel", trial: body.trial, dueAt: body.dueAt ? new Date(body.dueAt) : null };
    res.json({ warnings: checkPlanned(planned, known(ctx, await rankedPosts(ctx), body.except)) });
  });

  app.get("/api/followups", async (_req, res) => {
    const ranked = await rankedPosts(ctx);
    res.json({ hits: hitsToFollow(ranked, ctx.now(), known(ctx, ranked)) });
  });
}
