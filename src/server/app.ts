import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import express, { type ErrorRequestHandler, type Response } from "express";
import multer from "multer";
import { z, ZodError } from "zod";
import { describeAccount, describeComments } from "../ai/prompt.ts";
import type { HookScore } from "../ai/scripts.ts";
import type { StreamEvent } from "../ai/stream.ts";
import { bestTimes, rankPosts } from "../domain/metrics.ts";
import { lintCaption, lintOpening, PLAYBOOK, scorePosts, THRESHOLDS } from "../domain/playbook.ts";
import { analyze, nicheBrief } from "../domain/virality.ts";
import { voiceFields } from "../domain/voice.ts";
import { SKILL_IDS, type PublishRequest } from "../domain/types.ts";
import { InstagramError } from "../instagram/graph.ts";
import { authorizeUrl, codeFromRedirect, exchangeCode } from "../instagram/oauth.ts";
import type { Context } from "./context.ts";
import { registerAnalyticsRoutes } from "./analytics.ts";
import { registerCheckRoutes } from "./checks.ts";
import { registerCollabRoutes } from "./collabs.ts";
import { registerInboxRoutes } from "./inbox.ts";
import { registerLedgerRoutes } from "./ledger.ts";
import { registerCoverRoutes } from "./covers.ts";
import { registerRhythmRoutes } from "./rhythm.ts";
import { registerCutRoutes } from "./cuts.ts";
import { registerMontageRoutes } from "./montage.ts";
import { registerFunnelRoutes } from "./funnels.ts";
import { registerReelsAiRoutes } from "./reelsai.ts";
import { registerTextRoutes } from "./text.ts";
import { registerVariantRoutes } from "./variants.ts";
import { asBadRequest, BadRequest, uploadedFile } from "./http.ts";
import { registerTrialRoutes } from "./trials.ts";
import { loadSkills } from "./skills.ts";

const POSTS_FOR_STATS = 30;
const DAYS = 30;
const POSTS_FOR_VIRALITY = 50;

const settingsSchema = z.object({
  token: z.string().trim().nullable().optional(),
  apiVersion: z.string().regex(/^v\d+\.\d+$/).optional(),
  language: z.string().trim().min(1).optional(),
  publicBaseUrl: z.union([z.literal(""), z.url()]).optional(),
  claudeBin: z.string().trim().min(1).optional(),
  igAppId: z.union([z.literal(""), z.string().regex(/^\d+$/)]).optional(),
  igAppSecret: z.string().trim().optional(),
  redirectUri: z.url().optional(),
});

/** Instagram usernames: letters, digits, dots and underscores, without the @. */
const collaborators = z.array(z.string().regex(/^[A-Za-z0-9._]{1,30}$/, "Имя соавтора — как в Instagram, без @")).max(3, "Не больше трёх соавторов").optional();

const publishSchema = z
  .object({
    request: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("image"), imageUrl: z.url(), caption: z.string().max(2200), collaborators }),
      z.object({
        kind: z.literal("reel"),
        videoFile: z.string().min(1),
        caption: z.string().max(2200),
        shareToFeed: z.boolean(),
        trial: z.enum(["MANUAL", "SS_PERFORMANCE"]).nullable().default(null),
        coverMs: z.number().int().min(0).optional(),
        collaborators,
      }),
      z.object({
        kind: z.literal("carousel"),
        caption: z.string().max(2200),
        items: z.array(z.object({ kind: z.enum(["image", "video"]), url: z.url() })).min(2).max(10),
        collaborators,
      }),
    ]),
    dueAt: z.iso.datetime({ offset: true }).optional(),
  })
  .refine((b) => !(b.request.kind === "reel" && b.request.trial && b.request.collaborators?.length), {
    message: "У trial-рилса не бывает соавторов: его видят только те, кто на вас не подписан",
  });

const runSchema = z.object({
  skill: z.enum(SKILL_IDS),
  request: z.string().trim().min(1),
  includeAccount: z.boolean().default(false),
  usePlaybook: z.boolean().default(true),
  postId: z.string().optional(),
});

const lintSchema = z.object({ opening: z.string().default(""), caption: z.string().default("") });

function openStream(res: Response): (event: string, data: unknown) => void {
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  return (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function uploader(dir: string): multer.Multer {
  const safeName = (original: string) => `${randomUUID().slice(0, 8)}-${basename(original).replace(/[^\w.-]/g, "_")}`;
  return multer({
    storage: multer.diskStorage({ destination: dir, filename: (_req, file, cb) => cb(null, safeName(file.originalname)) }),
    limits: { fileSize: 1024 ** 3 },
  });
}

const firstCaptionLine = (caption: string) => caption.split("\n")[0]!.trim();

const PAGE_FILES = ["index.html", "app.js", "styles.css"];

/** The page files' sizes and change times, as one short string. */
function pageVersion(dir: string): string {
  return PAGE_FILES.map((f) => {
    const s = statSync(join(dir, f), { throwIfNoEntry: false });
    return s ? `${s.size.toString(36)}.${Math.floor(s.mtimeMs).toString(36)}` : "-";
  }).join("-");
}

/** hookscore.py on each caption's first line; without Python the list simply has no scores. */
async function hookScores(ctx: Context, captions: string[]): Promise<Map<string, HookScore>> {
  const lines = [...new Set(captions.map(firstCaptionLine).filter(Boolean))];
  const scores = await ctx.scripts.hookscore(lines).catch((): HookScore[] => []);
  return new Map(scores.map((h) => [h.hook, h]));
}

async function accountContext(ctx: Context): Promise<string> {
  const source = ctx.source();
  const posts = await source.posts(POSTS_FOR_STATS);
  return describeAccount(await source.profile(), rankPosts(posts, await ctx.insights(posts)));
}

async function commentsContext(ctx: Context, postId: string): Promise<string> {
  const source = ctx.source();
  const post = (await source.posts(POSTS_FOR_STATS)).find((p) => p.id === postId);
  return describeComments(post?.caption ?? "", await source.comments(postId));
}

/** The virality report over the latest posts, and the ig-viral request seeded with the account's topics. */
async function virality(ctx: Context) {
  const source = ctx.source();
  const [profile, posts] = await Promise.all([source.profile(), source.posts(POSTS_FOR_VIRALITY)]);
  const insights = await ctx.insights(posts);
  const snapshots = ctx.store.viewSnapshots(posts.map((p) => p.id));
  const report = analyze({ posts, insights, snapshots, now: ctx.now() });
  return { live: source.live, report, brief: nicheBrief(report, profile.biography) };
}

function errorStatus(err: unknown): number {
  if (err instanceof ZodError || err instanceof BadRequest) return 400;
  return err instanceof InstagramError ? 502 : 500;
}

function errorMessage(err: unknown): string {
  if (err instanceof ZodError) return z.prettifyError(err);
  return err instanceof Error ? err.message : String(err);
}

/** Errors become JSON, or a final SSE event when a stream already started. */
const onError: ErrorRequestHandler = (err, _req, res, _next) => {
  const message = errorMessage(err);
  if (res.headersSent) {
    res.write(`event: error\ndata: ${JSON.stringify({ message })}\n\n`);
    res.end();
    return;
  }
  res.status(errorStatus(err)).json({ error: message });
};

export function createApp(ctx: Context): express.Express {
  const app = express();
  const skills = loadSkills(ctx.config.pluginDir);
  const upload = uploader(ctx.uploadsDir);

  app.use(express.json({ limit: "1mb" }));
  const publicDir = ctx.config.publicDir ?? join(import.meta.dirname, "../../public");
  app.use(express.static(publicDir));
  app.use("/media", express.static(ctx.uploadsDir));
  app.use("/vendor/marked", express.static(join(import.meta.dirname, "../../node_modules/marked/lib")));

  app.get("/api/status", async (_req, res) => {
    const source = ctx.source();
    try {
      const profile = await source.profile();
      res.json({ live: source.live, username: profile.username, error: null });
    } catch (e) {
      res.json({ live: source.live, username: null, error: e instanceof Error ? e.message : String(e) });
    }
  });

  app.get("/api/settings", (_req, res) => {
    res.json({
      hasToken: ctx.store.getSetting("token") !== null,
      tokenUpdatedAt: ctx.store.getSetting("tokenUpdatedAt"),
      apiVersion: ctx.setting("apiVersion"),
      language: ctx.setting("language"),
      publicBaseUrl: ctx.setting("publicBaseUrl"),
      claudeBin: ctx.setting("claudeBin"),
      igAppId: ctx.setting("igAppId"),
      hasAppSecret: ctx.store.getSetting("igAppSecret") !== null,
      redirectUri: ctx.setting("redirectUri"),
    });
  });

  app.put("/api/settings", (req, res) => {
    const { token, ...rest } = settingsSchema.parse(req.body);
    if (token !== undefined) ctx.storeToken(token);
    for (const [key, value] of Object.entries(rest)) ctx.store.setSetting(key, value || null);
    res.json({ ok: true });
  });

  app.post("/api/settings/refresh-token", async (_req, res) => {
    const graph = ctx.graph();
    if (!graph) throw new BadRequest("Токен не задан");
    const { token, expiresInSeconds } = await graph.refreshToken();
    ctx.storeToken(token);
    res.json({ ok: true, expiresInSeconds });
  });

  app.get("/api/overview", async (_req, res) => {
    const source = ctx.source();
    const [profile, posts, followersDaily, reachDaily] = await Promise.all([
      source.profile(),
      source.posts(POSTS_FOR_STATS),
      source.accountDaily("follower_count", DAYS, ctx.now()).catch(() => []),
      source.accountDaily("reach", DAYS, ctx.now()).catch(() => []),
    ]);
    // The demo's made-up count would end up in the real account's history.
    if (source.live) ctx.store.recordFollowers(ctx.now().toISOString().slice(0, 10), profile.followers);
    const insights = await ctx.insights(posts);
    res.json({
      live: source.live,
      profile,
      followersDaily,
      reachDaily,
      followerHistory: ctx.store.followerHistory(),
      topPosts: rankPosts(posts, insights).slice(0, 6),
      bestTimes: bestTimes(posts, insights).slice(0, 8),
      postCount: posts.length,
    });
  });

  app.get("/api/posts", async (req, res) => {
    const limit = z.coerce.number().int().min(1).max(100).default(POSTS_FOR_STATS).parse(req.query.limit);
    const posts = await ctx.source().posts(limit);
    const byDate = new Map(posts.map((p, i) => [p.id, i]));
    const ranked = rankPosts(posts, await ctx.insights(posts));
    const cards = scorePosts(ranked);
    const hooks = await hookScores(ctx, ranked.map((r) => r.post.caption));
    res.json(
      ranked
        .map((r, rank) => ({ ...r, rank: rank + 1, scorecard: cards[r.post.id], hook: hooks.get(firstCaptionLine(r.post.caption)) ?? null }))
        .sort((a, b) => byDate.get(a.post.id)! - byDate.get(b.post.id)!),
    );
  });

  app.get("/api/auth/url", (_req, res) => {
    const appId = ctx.setting("igAppId");
    if (!appId) throw new BadRequest("Сначала укажите Instagram App ID");
    res.json({ url: authorizeUrl(appId, ctx.setting("redirectUri")) });
  });

  app.post("/api/auth/exchange", async (req, res) => {
    const { pasted } = z.object({ pasted: z.string() }).parse(req.body);
    const app = { appId: ctx.setting("igAppId"), appSecret: ctx.store.getSetting("igAppSecret") ?? "", redirectUri: ctx.setting("redirectUri") };
    if (!app.appId || !app.appSecret) throw new BadRequest("Сначала укажите Instagram App ID и секрет приложения");
    const code = asBadRequest(() => codeFromRedirect(pasted));
    const { token, expiresInSeconds } = await exchangeCode(app, code, ctx.config.fetch);
    ctx.storeToken(token);
    res.json({ ok: true, username: (await ctx.source().profile()).username, expiresInSeconds });
  });

  app.get("/api/playbook", (_req, res) => {
    res.json({ playbook: PLAYBOOK, thresholds: THRESHOLDS, hasFullText: ctx.playbook().hasFullText });
  });

  app.post("/api/playbook/lint", (req, res) => {
    const { opening, caption } = lintSchema.parse(req.body);
    res.json({ opening: opening.trim() ? lintOpening(opening) : [], caption: lintCaption(caption) });
  });

  app.get("/api/virality", async (_req, res) => {
    res.json(await virality(ctx));
  });

  app.get("/api/posts/:id/comments", async (req, res) => {
    res.json(await ctx.source().comments(req.params.id));
  });

  app.post("/api/comments/:id/reply", async (req, res) => {
    const { text } = z.object({ text: z.string().trim().min(1).max(2200) }).parse(req.body);
    res.json({ id: await ctx.source().reply(req.params.id, text) });
  });

  app.post("/api/comments/:id/hide", async (req, res) => {
    const { hidden } = z.object({ hidden: z.boolean() }).parse(req.body);
    await ctx.source().setHidden(req.params.id, hidden);
    res.json({ ok: true });
  });

  app.post("/api/uploads", upload.single("file"), (req, res) => {
    if (!req.file) throw new BadRequest("Файл не передан");
    const base = ctx.setting("publicBaseUrl").replace(/\/$/, "");
    res.json({ name: req.file.filename, publicUrl: base ? `${base}/media/${req.file.filename}` : null });
  });

  app.post("/api/publish", async (req, res) => {
    const body = publishSchema.parse(req.body);
    const request: PublishRequest =
      body.request.kind === "reel" ? { ...body.request, videoFile: uploadedFile(ctx, body.request.videoFile) } : body.request;
    const dueAt = body.dueAt ? new Date(body.dueAt) : ctx.now();
    const id = ctx.scheduler.schedule(request, dueAt);
    if (dueAt <= ctx.now()) await ctx.scheduler.tick(ctx.now());
    res.json(ctx.scheduler.get(id));
  });

  registerCheckRoutes(app, ctx);
  registerCoverRoutes(app, ctx);
  registerCollabRoutes(app, ctx);
  registerInboxRoutes(app, ctx);
  registerLedgerRoutes(app, ctx);
  registerTrialRoutes(app, ctx);
  registerVariantRoutes(app, ctx, upload);
  registerRhythmRoutes(app, ctx);
  registerCutRoutes(app, ctx);
  registerMontageRoutes(app, ctx);
  registerTextRoutes(app, ctx);
  registerFunnelRoutes(app, ctx);
  // Before the analytics tabs: /api/analytics/:tab would otherwise take "reels-ai".
  registerReelsAiRoutes(app, ctx);
  registerAnalyticsRoutes(app, ctx);

  app.get("/api/schedule", (_req, res) => {
    res.json(ctx.scheduler.list());
  });

  app.delete("/api/schedule/:id", (req, res) => {
    if (!ctx.scheduler.cancel(Number(req.params.id))) throw new BadRequest("Отменить можно только запланированный пост");
    res.json({ ok: true });
  });

  app.post("/api/schedule/:id/retry", async (req, res) => {
    const id = Number(req.params.id);
    if (!ctx.scheduler.retry(id, ctx.now())) throw new BadRequest("Повторить можно только неудачную публикацию");
    await ctx.scheduler.tick(ctx.now());
    res.json(ctx.scheduler.get(id));
  });

  app.get("/api/skills", (_req, res) => {
    res.json(skills);
  });

  app.post("/api/ai/runs", async (req, res) => {
    const body = runSchema.parse(req.body);
    const parts = [body.includeAccount ? await accountContext(ctx) : "", body.postId ? await commentsContext(ctx, body.postId) : ""];
    const send = openStream(res);
    const guidelines = body.usePlaybook ? ctx.playbook().text : "";
    const run = await ctx.runner().start(body.skill, body.request, parts.filter(Boolean).join("\n\n"), (e: StreamEvent) => send(e.type, e), guidelines);
    send("done", run);
    res.end();
  });

  app.post("/api/ai/runs/:id/messages", async (req, res) => {
    const { message } = z.object({ message: z.string().trim().min(1) }).parse(req.body);
    if (!ctx.store.run(req.params.id)) throw new BadRequest("Нет такого запуска");
    const send = openStream(res);
    const run = await ctx.runner().followUp(req.params.id, message, (e: StreamEvent) => send(e.type, e));
    send("done", run);
    res.end();
  });

  // `running`: Claude is still working on it, so a page opened or reloaded meanwhile can follow it.
  app.get("/api/ai/runs", (_req, res) => {
    res.json(ctx.store.runs(50).map((run) => ({ ...run, running: ctx.activeRuns.has(run.id) })));
  });

  app.get("/api/ai/runs/:id", (req, res) => {
    const run = ctx.store.run(req.params.id);
    if (!run) throw new BadRequest("Нет такого запуска");
    res.json({ ...run, running: ctx.activeRuns.has(run.id) });
  });

  /** Changes whenever a page file changes, so an open page can offer to reload. */
  app.get("/api/version", (_req, res) => {
    res.json({ version: pageVersion(publicDir) });
  });

  app.get("/api/voice", (_req, res) => {
    const path = ctx.config.voicePath;
    const exists = existsSync(path);
    const content = readFileSync(exists ? path : join(ctx.config.pluginDir, "templates/voice.md"), "utf8");
    res.json({ path, exists, content, fields: voiceFields(content) });
  });

  app.put("/api/voice", (req, res) => {
    const { content } = z.object({ content: z.string().max(200_000) }).parse(req.body);
    mkdirSync(dirname(ctx.config.voicePath), { recursive: true });
    writeFileSync(ctx.config.voicePath, content);
    res.json({ ok: true, fields: voiceFields(content) });
  });

  app.use(onError);
  return app;
}
