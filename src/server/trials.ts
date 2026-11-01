// The trial-reel queue: daily slots, batch adding, reordering. Publishing itself is the scheduler's job.
import type express from "express";
import { z } from "zod";
import { slotWarning } from "../domain/checks.ts";
import { moveInQueue, nextFreeSlots, repack, type SlotPlan } from "../domain/slots.ts";
import { accountTrials, publishedMediaIds, type AccountTrial } from "../domain/trials.ts";
import type { ScheduledPost, TrialGraduation } from "../domain/types.ts";
import { withWarnings } from "./checks.ts";
import type { Context } from "./context.ts";
import { asBadRequest, BadRequest, uploadedFile } from "./http.ts";

/** One reel a day, 19:00 in Warsaw: more than one a day cut the account's median views in October. */
const DEFAULT_SLOTS: SlotPlan = { times: ["18:00"], timeZone: "UTC" };
const HISTORY = 50;
const ACCOUNT_POSTS = 50;

const slotsSchema = z.object({
  times: z
    .array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Время в формате ЧЧ:ММ"))
    .max(24)
    .refine((times) => new Set(times).size === times.length, "Время слотов не должно повторяться"),
  timeZone: z.enum(["UTC", "local"]),
});

const batchSchema = z.object({
  graduation: z.enum(["MANUAL", "SS_PERFORMANCE"]),
  items: z.array(z.object({ videoFile: z.string().min(1), caption: z.string().max(2200) })).min(1).max(100),
});

function isTrial(p: ScheduledPost): boolean {
  return p.request.kind === "reel" && p.request.trial !== null;
}

/** The saved slot plan; a value that no longer parses falls back to the default. */
function slotPlan(ctx: Context): SlotPlan {
  const saved = ctx.store.getSetting("trialSlots");
  const parsed = saved ? slotsSchema.safeParse(JSON.parse(saved)) : null;
  return parsed?.success ? parsed.data : DEFAULT_SLOTS;
}

function queueOf(ctx: Context): ScheduledPost[] {
  return ctx.scheduler.list().filter((p) => isTrial(p) && p.state.status === "scheduled");
}

function historyOf(ctx: Context): ScheduledPost[] {
  return ctx.scheduler
    .list()
    .filter((p) => isTrial(p) && p.state.status !== "scheduled")
    .sort((a, b) => b.dueAt.getTime() - a.dueAt.getTime())
    .slice(0, HISTORY);
}

/** Trial reels on the account: ours by media id, and any reel Instagram kept out of followers' feed. */
async function trialsOnAccount(ctx: Context, history: ScheduledPost[]): Promise<AccountTrial[]> {
  const posts = await ctx.source().posts(ACCOUNT_POSTS);
  return accountTrials(posts, await ctx.insights(posts), publishedMediaIds(history));
}

/** Puts trial reels into the next free slots after the queue; returns their schedule ids. */
export function scheduleTrials(ctx: Context, items: { videoFile: string; caption: string }[], graduation: TrialGraduation): number[] {
  const queued = queueOf(ctx).map((p) => p.dueAt);
  const last = Math.max(ctx.now().getTime(), ...queued.map((d) => d.getTime()));
  const slots = nextFreeSlots(slotPlan(ctx), new Date(last), queued, items.length);
  if (slots.length < items.length) throw new BadRequest("Не заданы слоты публикации");
  return items.map((item, i) =>
    ctx.scheduler.schedule({ kind: "reel", videoFile: item.videoFile, caption: item.caption, shareToFeed: false, trial: graduation }, slots[i]!),
  );
}

export function registerTrialRoutes(app: express.Express, ctx: Context): void {
  const queueItems = () => queueOf(ctx).map((p) => ({ id: p.id, dueAt: p.dueAt }));
  const apply = (updates: { id: number; dueAt: Date }[]) => updates.forEach((u) => ctx.scheduler.reschedule(u.id, u.dueAt));

  app.get("/api/trials", async (_req, res) => {
    const history = historyOf(ctx);
    const slots = slotPlan(ctx);
    res.json({
      slots,
      slotWarning: slotWarning(slots.times),
      queue: await withWarnings(ctx, queueOf(ctx)),
      history,
      accountTrials: await trialsOnAccount(ctx, history),
    });
  });

  app.put("/api/trials/slots", (req, res) => {
    const plan = slotsSchema.parse(req.body);
    ctx.store.setSetting("trialSlots", JSON.stringify({ ...plan, times: [...plan.times].sort() }));
    res.json({ ok: true });
  });

  app.post("/api/trials", (req, res) => {
    const { graduation, items } = batchSchema.parse(req.body);
    const files = items.map((item) => ({ videoFile: uploadedFile(ctx, item.videoFile), caption: item.caption }));
    res.json({ ok: true, ids: scheduleTrials(ctx, files, graduation) });
  });

  app.post("/api/trials/repack", (_req, res) => {
    apply(repack(queueItems(), slotPlan(ctx), ctx.now()));
    res.json({ ok: true });
  });

  app.post("/api/trials/:id/move", (req, res) => {
    const { direction } = asBadRequest(() => z.object({ direction: z.enum(["up", "down"]) }).parse(req.body));
    const id = Number(req.params.id);
    if (!queueItems().some((q) => q.id === id)) throw new BadRequest("Такого рилса нет в очереди");
    apply(moveInQueue(queueItems(), id, direction));
    res.json({ ok: true });
  });
}
