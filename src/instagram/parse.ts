// Instagram responses are parsed here, once, where they enter the app.
import type { Thread } from "../domain/inbox.ts";
import { z } from "zod";
import type { Breakdown, Comment, DailyValue, Post, PostInsights, Profile } from "../domain/types.ts";

const profileSchema = z.object({
  user_id: z.union([z.string(), z.number()]).transform(String),
  username: z.string(),
  name: z.string().default(""),
  account_type: z.string().default(""),
  profile_picture_url: z.string().nullable().default(null),
  biography: z.string().default(""),
  website: z.string().nullable().default(null),
  followers_count: z.number().default(0),
  follows_count: z.number().default(0),
  media_count: z.number().default(0),
});

export function parseProfile(raw: unknown): Profile {
  const p = profileSchema.parse(raw);
  return {
    id: p.user_id,
    username: p.username,
    name: p.name,
    accountType: p.account_type,
    pictureUrl: p.profile_picture_url,
    biography: p.biography,
    website: p.website,
    followers: p.followers_count,
    follows: p.follows_count,
    mediaCount: p.media_count,
  };
}

const postSchema = z.object({
  id: z.string(),
  caption: z.string().default(""),
  media_type: z.enum(["IMAGE", "VIDEO", "CAROUSEL_ALBUM"]),
  media_product_type: z.enum(["FEED", "REELS", "STORY", "AD"]).default("FEED"),
  media_url: z.string().nullable().default(null),
  thumbnail_url: z.string().nullable().default(null),
  permalink: z.string(),
  timestamp: z.string(),
  like_count: z.number().default(0),
  comments_count: z.number().default(0),
  is_shared_to_feed: z.boolean().optional(),
});

const pageSchema = z.object({
  data: z.array(z.unknown()),
  paging: z.object({ next: z.string().nullable().default(null) }).default({ next: null }),
});

export function parsePage(raw: unknown): { items: unknown[]; next: string | null } {
  const page = pageSchema.parse(raw);
  return { items: page.data, next: page.paging.next };
}

export function parsePost(raw: unknown): Post {
  const p = postSchema.parse(raw);
  return {
    id: p.id,
    caption: p.caption,
    kind: p.media_type,
    surface: p.media_product_type,
    mediaUrl: p.media_url,
    thumbnailUrl: p.thumbnail_url,
    permalink: p.permalink,
    postedAt: new Date(p.timestamp),
    likes: p.like_count,
    comments: p.comments_count,
    sharedToFeed: p.is_shared_to_feed,
  };
}

const metricSchema = z.object({
  name: z.string(),
  values: z.array(z.object({ value: z.number(), end_time: z.string().optional() })).default([]),
  total_value: z.object({ value: z.number() }).optional(),
});
const insightsSchema = z.object({ data: z.array(metricSchema) });

const INSIGHT_KEYS: Record<string, keyof PostInsights> = {
  reach: "reach",
  views: "views",
  saved: "saved",
  shares: "shares",
  total_interactions: "totalInteractions",
};

export function parsePostInsights(raw: unknown): PostInsights {
  const insights: PostInsights = {};
  for (const m of insightsSchema.parse(raw).data) {
    const key = INSIGHT_KEYS[m.name];
    const value = m.total_value?.value ?? m.values[0]?.value;
    if (key && value !== undefined) insights[key] = value;
  }
  return insights;
}

/**
 * Metrics asked apart from the base set, because Instagram may refuse them for a post:
 * reels' skip rate (percent → 0..1) and watch times (ms), feed posts' follows and profile visits.
 */
const EXTRA_KEYS: Record<string, [keyof PostInsights, number]> = {
  reels_skip_rate: ["skipRate", 0.01],
  ig_reels_avg_watch_time: ["avgWatchMs", 1],
  ig_reels_video_view_total_time: ["totalWatchMs", 1],
  follows: ["follows", 1],
  profile_visits: ["profileVisits", 1],
};

export function parseExtraInsights(raw: unknown): PostInsights {
  const insights: PostInsights = {};
  for (const m of insightsSchema.parse(raw).data) {
    const value = m.total_value?.value ?? m.values[0]?.value;
    const entry = EXTRA_KEYS[m.name];
    if (entry && value !== undefined) insights[entry[0]] = value * entry[1];
  }
  return insights;
}

const breakdownSchema = z.object({
  data: z.array(
    z.object({
      total_value: z
        .object({
          breakdowns: z
            .array(z.object({ results: z.array(z.object({ dimension_values: z.array(z.string()).min(1), value: z.number() })).default([]) }))
            .default([]),
        })
        .optional(),
    }),
  ),
});

/** A total_value insight split by one breakdown, as { dimension value: count }. */
export function parseBreakdown(raw: unknown): Breakdown {
  const [metric] = breakdownSchema.parse(raw).data;
  const results = metric?.total_value?.breakdowns[0]?.results ?? [];
  return Object.fromEntries(results.map((r) => [r.dimension_values[0]!, r.value]));
}

/** A total_value insight taken whole; none counts as zero. */
export function parseTotal(raw: unknown): number {
  return insightsSchema.parse(raw).data[0]?.total_value?.value ?? 0;
}

export function parseDaily(raw: unknown): DailyValue[] {
  const [metric] = insightsSchema.parse(raw).data;
  return (metric?.values ?? [])
    .filter((v) => v.end_time)
    .map((v) => ({ date: v.end_time!.slice(0, 10), value: v.value }));
}

const replySchema = z.object({ id: z.string(), text: z.string().default(""), username: z.string().default(""), timestamp: z.string() });
const commentSchema = replySchema.extend({
  like_count: z.number().default(0),
  hidden: z.boolean().default(false),
  replies: z.object({ data: z.array(replySchema) }).default({ data: [] }),
});

export function parseComment(raw: unknown, postId: string): Comment {
  const c = commentSchema.parse(raw);
  return {
    id: c.id,
    postId,
    author: c.username,
    text: c.text,
    postedAt: new Date(c.timestamp),
    likes: c.like_count,
    hidden: c.hidden,
    replies: c.replies.data.map((r) => ({ id: r.id, author: r.username, text: r.text, postedAt: new Date(r.timestamp) })),
  };
}

export const sentSchema = z.object({ recipient_id: z.union([z.string(), z.number()]).transform(String) });
export const followSchema = z.object({ is_user_follow_business: z.boolean().optional() });

const personSchema = z.object({ id: z.string(), username: z.string().optional() });
const conversationsSchema = z.object({
  data: z.array(
    z.object({
      id: z.string().default(""),
      participants: z.object({ data: z.array(personSchema) }).default({ data: [] }),
      messages: z
        .object({ data: z.array(z.object({ id: z.string(), created_time: z.string(), from: personSchema, message: z.string().default("") })) })
        .default({ data: [] }),
    }),
  ),
});

/** Every message of every conversation, as who wrote what when. */
export function parseConversations(raw: unknown): { id: string; userId: string; text: string; at: Date }[] {
  return conversationsSchema.parse(raw).data.flatMap((c) => c.messages.data.map((m) => ({ id: m.id, userId: m.from.id, text: m.message, at: new Date(m.created_time) })));
}

/** Each conversation as a thread with the other person; the account's own messages are marked. */
export function parseThreads(raw: unknown, ownId: string): Thread[] {
  return conversationsSchema.parse(raw).data.map((c) => {
    const other = c.participants.data.find((p) => p.id !== ownId) ?? c.messages.data.map((m) => m.from).find((f) => f.id !== ownId);
    return {
      id: c.id,
      userId: other?.id ?? "",
      username: other?.username ?? "",
      messages: c.messages.data.map((m) => ({ id: m.id, text: m.message, at: new Date(m.created_time), mine: m.from.id === ownId })),
    };
  });
}

export const idSchema = z.object({ id: z.union([z.string(), z.number()]).transform(String) });
export const uploadContainerSchema = idSchema.extend({ uri: z.string().optional() });
export const containerStatusSchema = z.object({
  status_code: z.enum(["EXPIRED", "ERROR", "FINISHED", "IN_PROGRESS", "PUBLISHED"]),
  status: z.string().optional(),
});
export const refreshSchema = z.object({ access_token: z.string(), expires_in: z.number() });
export const errorSchema = z.object({ error: z.object({ message: z.string(), code: z.number().optional() }) });
