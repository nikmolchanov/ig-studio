// Instagram API with Instagram Login (graph.instagram.com).
import { setTimeout as sleep } from "node:timers/promises";
import { ZodError } from "zod";
import type { Thread } from "../domain/inbox.ts";
import type { ShareFile } from "../media/publiclink.ts";
import type { Audience, Breakdown, Comment, DailyValue, DemographicKey, Post, PostInsights, Profile, PublishRequest, Surface, TrialGraduation } from "../domain/types.ts";
import {
  containerStatusSchema,
  errorSchema,
  followSchema,
  idSchema,
  parseConversations,
  sentSchema,
  parseComment,
  parseBreakdown,
  parseDaily,
  parseExtraInsights,
  parsePage,
  parsePost,
  parsePostInsights,
  parseProfile,
  parseThreads,
  parseTotal,
  refreshSchema,
} from "./parse.ts";
import type { AccountMetric, IncomingMessage, InstagramSource, SumMetric, TotalBreakdown, TotalMetric } from "./source.ts";

const HOST = "https://graph.instagram.com";
const PROFILE_FIELDS =
  "user_id,username,name,account_type,profile_picture_url,biography,website,followers_count,follows_count,media_count";
const POST_FIELDS =
  "id,caption,media_type,media_product_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count,is_shared_to_feed";
const COMMENT_FIELDS = "id,text,username,timestamp,like_count,hidden,replies{id,text,username,timestamp}";
const FULL_METRICS = "reach,views,saved,shares,total_interactions";
const SAFE_METRICS = "reach,saved,total_interactions";
// Asked separately: Meta marks the reel ones "in development" and refuses follows on some posts,
// and a rejected one must not cost the views above.
const EXTRA_METRICS: Partial<Record<Surface, string>> = {
  REELS: "reels_skip_rate,ig_reels_avg_watch_time,ig_reels_video_view_total_time",
  FEED: "follows,profile_visits",
};
const DEMOGRAPHIC_METRICS: Record<Audience, string> = {
  followers: "follower_demographics",
  engaged: "engaged_audience_demographics",
  reached: "reached_audience_demographics",
};
const POLL_ATTEMPTS = 60;
const POLL_INTERVAL_MS = 5000;
const DAY_MS = 86_400_000;

/** Who a reel goes to: followers (and the feed, if asked) or, for a trial reel, non-followers only. */
function reelAudience(shareToFeed: boolean, trial: TrialGraduation | null): Params {
  if (trial) return { trial_params: JSON.stringify({ graduation_strategy: trial }) };
  return { share_to_feed: String(shareToFeed) };
}

const seconds = (at: Date): string => String(Math.floor(at.getTime() / 1000));

/** Co-authors invited to a post; nothing is sent without them. */
const coAuthors = (list: string[] | undefined): Params => (list?.length ? { collaborators: JSON.stringify(list) } : {});

/** The reel's cover frame; without it Instagram takes the first. */
const cover = (ms: number | undefined): Params => (ms === undefined ? {} : { thumb_offset: String(ms) });

export class InstagramError extends Error {
  readonly code: number | undefined;
  constructor(message: string, code?: number) {
    super(message);
    this.name = "InstagramError";
    this.code = code;
  }
}

export interface GraphOptions {
  token: string;
  version: string;
  /** Gives a reel on disk the public link Instagram downloads it from (PUB-03). */
  share: ShareFile;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<unknown>;
}

type Params = Record<string, string>;

export class GraphSource implements InstagramSource {
  readonly live = true;
  private readonly opts: Required<GraphOptions>;

  constructor(opts: GraphOptions) {
    this.opts = { ...opts, fetch: opts.fetch ?? globalThis.fetch, sleep: opts.sleep ?? sleep };
  }

  async profile(): Promise<Profile> {
    return this.parse(parseProfile, await this.get("me", { fields: PROFILE_FIELDS }));
  }

  async posts(limit: number): Promise<Post[]> {
    const posts: Post[] = [];
    let url: string | null = this.url("me/media", { fields: POST_FIELDS, limit: String(Math.min(limit, 100)) });
    while (url && posts.length < limit) {
      const page: { items: unknown[]; next: string | null } = this.parse(parsePage, await this.request(url));
      posts.push(...page.items.map((item) => this.parse(parsePost, item)));
      url = page.next;
    }
    return posts.slice(0, limit);
  }

  async postInsights(postId: string, surface?: Surface): Promise<PostInsights> {
    const base = await this.baseInsights(postId);
    const extra = surface && EXTRA_METRICS[surface];
    return extra ? { ...base, ...(await this.extraInsights(postId, extra)) } : base;
  }

  private baseInsights(postId: string): Promise<PostInsights> {
    return this.insightsOr(postId, FULL_METRICS, parsePostInsights, async () =>
      this.parse(parsePostInsights, await this.get(`${postId}/insights`, { metric: SAFE_METRICS })),
    );
  }

  /** The surface's extra metrics, or nothing when Instagram does not offer them for this post. */
  private extraInsights(postId: string, metric: string): Promise<PostInsights> {
    return this.insightsOr(postId, metric, parseExtraInsights, async () => ({}));
  }

  /** Insights for `metric`, or what `otherwise` gives when Instagram rejects the request. Other failures propagate. */
  private async insightsOr(
    postId: string,
    metric: string,
    read: (raw: unknown) => PostInsights,
    otherwise: () => Promise<PostInsights>,
  ): Promise<PostInsights> {
    try {
      return this.parse(read, await this.get(`${postId}/insights`, { metric }));
    } catch (e) {
      if (!(e instanceof InstagramError)) throw e;
      return otherwise();
    }
  }

  async accountDaily(metric: AccountMetric, days: number, now = new Date()): Promise<DailyValue[]> {
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const since = String((today - days * DAY_MS) / 1000);
    const until = String(today / 1000);
    return this.parse(parseDaily, await this.get("me/insights", { metric, period: "day", since, until }));
  }

  async accountTotal(metric: TotalMetric, breakdown: TotalBreakdown, since: Date, until: Date): Promise<Breakdown> {
    const params = { metric, breakdown, period: "day", metric_type: "total_value", since: seconds(since), until: seconds(until) };
    return this.parse(parseBreakdown, await this.get("me/insights", params));
  }

  async accountSum(metric: SumMetric, since: Date, until: Date): Promise<number> {
    const params = { metric, period: "day", metric_type: "total_value", since: seconds(since), until: seconds(until) };
    return this.parse(parseTotal, await this.get("me/insights", params));
  }

  async demographics(audience: Audience, key: DemographicKey): Promise<Breakdown> {
    const params = { metric: DEMOGRAPHIC_METRICS[audience], period: "lifetime", metric_type: "total_value", breakdown: key, timeframe: "this_month" };
    return this.parse(parseBreakdown, await this.get("me/insights", params));
  }

  async comments(postId: string): Promise<Comment[]> {
    const page = this.parse(parsePage, await this.get(`${postId}/comments`, { fields: COMMENT_FIELDS, limit: "50" }));
    return page.items.map((c) => this.parse((raw) => parseComment(raw, postId), c));
  }

  async reply(commentId: string, text: string): Promise<string> {
    return this.parse(idSchema.parse, await this.post(`${commentId}/replies`, { message: text })).id;
  }

  async setHidden(commentId: string, hidden: boolean): Promise<void> {
    await this.post(commentId, { hide: String(hidden) });
  }

  async publish(request: PublishRequest, containerId: string | null, onContainer: (id: string) => void): Promise<string> {
    let id = containerId;
    if (id) await this.waitUntilFinished(id);
    else id = await this.newContainer(request, onContainer);
    return this.parse(idSchema.parse, await this.post("me/media_publish", { creation_id: id })).id;
  }

  /** Creates the post's container and waits until Instagram has processed it. A reel's link is open only for that time (PUB-10). */
  private async newContainer(request: PublishRequest, onContainer: (id: string) => void): Promise<string> {
    if (request.kind !== "reel") return this.processed(await this.createContainer(request), onContainer);
    const link = await this.opts.share(request.videoFile);
    try {
      return await this.processed(await this.reelContainer(request, link.url), onContainer);
    } finally {
      await link.close();
    }
  }

  private async processed(id: string, onContainer: (id: string) => void): Promise<string> {
    onContainer(id);
    await this.waitUntilFinished(id);
    return id;
  }

  async sendPrivateReply(commentId: string, text: string): Promise<string> {
    return this.parse(sentSchema.parse, await this.post("me/messages", { recipient: JSON.stringify({ comment_id: commentId }), message: JSON.stringify({ text }) })).recipient_id;
  }

  async sendMessage(userId: string, text: string): Promise<void> {
    await this.post("me/messages", { recipient: JSON.stringify({ id: userId }), message: JSON.stringify({ text }) });
  }

  async incomingMessages(ownId: string, since: Date): Promise<IncomingMessage[]> {
    const all = this.parse(parseConversations, await this.get("me/conversations", { platform: "instagram", fields: "messages.limit(20){id,created_time,from,message}" }));
    return all.filter((m) => m.userId !== ownId && m.at.getTime() >= since.getTime());
  }

  async conversations(ownId: string): Promise<Thread[]> {
    const fields = "participants,messages.limit(20){id,created_time,from,message}";
    return this.parse((raw) => parseThreads(raw, ownId), await this.get("me/conversations", { platform: "instagram", fields, limit: "25" }));
  }

  async followsMe(userId: string): Promise<boolean | null> {
    return this.parse(followSchema.parse, await this.get(userId, { fields: "is_user_follow_business" })).is_user_follow_business ?? null;
  }

  async refreshToken(): Promise<{ token: string; expiresInSeconds: number }> {
    const url = `${HOST}/refresh_access_token?${new URLSearchParams({ grant_type: "ig_refresh_token", access_token: this.opts.token })}`;
    const r = this.parse(refreshSchema.parse, await this.request(url, { method: "GET" }, false));
    return { token: r.access_token, expiresInSeconds: r.expires_in };
  }

  private async createContainer(request: Exclude<PublishRequest, { kind: "reel" }>): Promise<string> {
    if (request.kind === "image") return this.container({ image_url: request.imageUrl, caption: request.caption, ...coAuthors(request.collaborators) });
    const children: string[] = [];
    for (const item of request.items) {
      const media: Params = item.kind === "image" ? { image_url: item.url } : { media_type: "VIDEO", video_url: item.url };
      const child = await this.container({ ...media, is_carousel_item: "true" });
      await this.waitUntilFinished(child);
      children.push(child);
    }
    return this.container({ media_type: "CAROUSEL", children: children.join(","), caption: request.caption, ...coAuthors(request.collaborators) });
  }

  /** Instagram with Instagram Login takes a reel only from a public URL; it refuses resumable upload (PUB-C1, retired). */
  private reelContainer(request: Extract<PublishRequest, { kind: "reel" }>, videoUrl: string): Promise<string> {
    return this.container({
      media_type: "REELS",
      video_url: videoUrl,
      caption: request.caption,
      ...reelAudience(request.shareToFeed, request.trial),
      ...cover(request.coverMs),
      ...coAuthors(request.collaborators),
    });
  }

  private async container(params: Params): Promise<string> {
    return this.parse(idSchema.parse, await this.post("me/media", params)).id;
  }

  private async waitUntilFinished(containerId: string): Promise<void> {
    for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt++) {
      const s = this.parse(containerStatusSchema.parse, await this.get(containerId, { fields: "status_code,status" }));
      if (s.status_code === "FINISHED") return;
      if (s.status_code === "PUBLISHED") throw new InstagramError(`Container ${containerId} is already published`);
      if (s.status_code !== "IN_PROGRESS") throw new InstagramError(s.status || `Container ${containerId}: ${s.status_code}`);
      await this.opts.sleep(POLL_INTERVAL_MS);
    }
    throw new InstagramError(`Container ${containerId} did not finish processing in time`);
  }

  private url(path: string, params: Params): string {
    return `${HOST}/${this.opts.version}/${path}?${new URLSearchParams(params)}`;
  }

  private get(path: string, params: Params): Promise<unknown> {
    return this.request(this.url(path, params));
  }

  private post(path: string, params: Params): Promise<unknown> {
    const init = { method: "POST", body: new URLSearchParams(params).toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" } };
    return this.request(`${HOST}/${this.opts.version}/${path}`, init);
  }

  private async request(url: string, init: RequestInit = {}, bearer = true): Promise<unknown> {
    const headers = { ...(init.headers as Record<string, string>), ...(bearer ? { Authorization: `Bearer ${this.opts.token}` } : {}) };
    const response = await this.opts.fetch(url, { ...init, headers });
    const body: unknown = await response.json().catch(() => ({}));
    const error = errorSchema.safeParse(body);
    if (error.success) throw new InstagramError(error.data.error.message, error.data.error.code);
    if (!response.ok) throw new InstagramError(`Instagram returned HTTP ${response.status}`);
    return body;
  }

  /** Every response passes through here, so a shape mismatch is always an InstagramError. */
  private parse<T>(read: (raw: unknown) => T, body: unknown): T {
    try {
      return read(body);
    } catch (e) {
      if (e instanceof ZodError) throw new InstagramError(`Unexpected response from Instagram: ${e.message}`);
      throw e;
    }
  }
}
