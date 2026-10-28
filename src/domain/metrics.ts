import type { DailyValue, Post, PostInsights } from "./types.ts";

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function engagementRate(post: Post, insights: PostInsights): number | null {
  if (!insights.reach) return null;
  const actions = post.likes + post.comments + (insights.saved ?? 0) + (insights.shares ?? 0);
  return actions / insights.reach;
}

export interface RankedPost {
  post: Post;
  insights: PostInsights;
  /** The value the multiple is computed from: views, else reach, else likes. */
  score: number;
  multiple: number | null;
  engagement: number | null;
}

/** What a post is judged by: views, else reach, else likes. */
export function performance(post: Post, insights: PostInsights): number {
  return insights.views ?? insights.reach ?? post.likes;
}

export function rankPosts(posts: Post[], insightsById: Record<string, PostInsights>): RankedPost[] {
  const rows = posts.map((post) => {
    const insights = insightsById[post.id] ?? {};
    return { post, insights, score: performance(post, insights), engagement: engagementRate(post, insights) };
  });
  const base = median(rows.map((r) => r.score));
  return rows
    .map((r) => ({ ...r, multiple: base ? r.score / base : null }))
    .sort((a, b) => b.score - a.score);
}

export interface TimeSlot {
  weekday: number; // 0 = Sunday, local time
  hour: number;
  posts: number;
  score: number;
}

export function bestTimes(posts: Post[], insightsById: Record<string, PostInsights>): TimeSlot[] {
  const slots = new Map<string, { weekday: number; hour: number; rates: number[] }>();
  for (const post of posts) {
    const rate = engagementRate(post, insightsById[post.id] ?? {});
    if (rate === null) continue;
    const weekday = post.postedAt.getDay();
    const hour = post.postedAt.getHours();
    const key = `${weekday}:${hour}`;
    const slot = slots.get(key) ?? { weekday, hour, rates: [] };
    slot.rates.push(rate);
    slots.set(key, slot);
  }
  return [...slots.values()]
    .map((s) => ({ weekday: s.weekday, hour: s.hour, posts: s.rates.length, score: median(s.rates)! }))
    .sort((a, b) => b.score - a.score);
}

export function growth(counts: DailyValue[]): DailyValue[] {
  const sorted = [...counts].sort((a, b) => a.date.localeCompare(b.date));
  return sorted.slice(1).map((day, i) => ({ date: day.date, value: day.value - sorted[i]!.value }));
}
