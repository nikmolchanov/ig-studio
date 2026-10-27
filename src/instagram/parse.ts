// Instagram responses are parsed here, once, where they enter the app.
import { z } from "zod";
import type { Comment, DailyValue, MediaKind, Post, PostInsights, Profile, Surface } from "../domain/types.ts";

const profileSchema = z.object({
  user_id: z.union([z.string(), z.number()]).transform(String),
  username: z.string(),
  name: z.string().optional(),
  account_type: z.string().optional(),
  profile_picture_url: z.string().optional(),
  biography: z.string().optional(),
  website: z.string().optional(),
  followers_count: z.number().default(0),
  follows_count: z.number().default(0),
  media_count: z.number().default(0),
});

export function parseProfile(raw: unknown): Profile {
  const p = profileSchema.parse(raw);
  return {
    id: p.user_id,
    username: p.username,
    name: p.name ?? "",
    accountType: p.account_type ?? "",
    pictureUrl: p.profile_picture_url ?? null,
    biography: p.biography ?? "",
    website: p.website ?? null,
    followers: p.followers_count,
    follows: p.follows_count,
    mediaCount: p.media_count,
  };
}

const postSchema = z.object({
  id: z.string(),
  caption: z.string().optional(),
  media_type: z.enum(["IMAGE", "VIDEO", "CAROUSEL_ALBUM"]),
  media_product_type: z.enum(["FEED", "REELS", "STORY", "AD"]).optional(),
  media_url: z.string().optional(),
  thumbnail_url: z.string().optional(),
  permalink: z.string(),
  timestamp: z.string(),
  like_count: z.number().default(0),
  comments_count: z.number().default(0),
});

const pageSchema = z.object({
  data: z.array(z.unknown()),
  paging: z.object({ next: z.string().optional() }).optional(),
});

export function parsePage(raw: unknown): { items: unknown[]; next: string | null } {
  const page = pageSchema.parse(raw);
  return { items: page.data, next: page.paging?.next ?? null };
}

export function parsePost(raw: unknown): Post {
  const p = postSchema.parse(raw);
  return {
    id: p.id,
    caption: p.caption ?? "",
    kind: p.media_type as MediaKind,
    surface: (p.media_product_type ?? "FEED") as Surface,
    mediaUrl: p.media_url ?? null,
    thumbnailUrl: p.thumbnail_url ?? null,
    permalink: p.permalink,
    postedAt: new Date(p.timestamp),
    likes: p.like_count,
    comments: p.comments_count,
  };
}

const metricSchema = z.object({
  name: z.string(),
  values: z.array(z.object({ value: z.number(), end_time: z.string().optional() })).optional(),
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
    const value = m.total_value?.value ?? m.values?.[0]?.value;
    if (key && value !== undefined) insights[key] = value;
  }
  return insights;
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
  replies: z.object({ data: z.array(replySchema) }).optional(),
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
    replies: (c.replies?.data ?? []).map((r) => ({ id: r.id, author: r.username, text: r.text, postedAt: new Date(r.timestamp) })),
  };
}

export const idSchema = z.object({ id: z.union([z.string(), z.number()]).transform(String) });
export const uploadContainerSchema = idSchema.extend({ uri: z.string().optional() });
export const containerStatusSchema = z.object({
  status_code: z.enum(["EXPIRED", "ERROR", "FINISHED", "IN_PROGRESS", "PUBLISHED"]),
  status: z.string().optional(),
});
export const refreshSchema = z.object({ access_token: z.string(), expires_in: z.number() });
export const errorSchema = z.object({ error: z.object({ message: z.string(), code: z.number().optional() }) });
