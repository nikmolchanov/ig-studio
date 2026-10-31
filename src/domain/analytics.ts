// Profile analytics: rates per post, follower growth, reach and audience.
import { engagementRate } from "./metrics.ts";
import type { Audience, Breakdown, DailyValue, MediaKind, Post, PostInsights, Surface } from "./types.ts";

const DAY_MS = 86_400_000;
const WEEK = 7;

export interface PostRow {
  id: string;
  caption: string;
  permalink: string;
  kind: MediaKind;
  surface: Surface;
  postedAt: Date;
  /** A trial reel: shown to non-followers only. */
  trial: boolean;
  reach: number | null;
  views: number | null;
  likes: number;
  comments: number;
  saves: number | null;
  shares: number | null;
  er: number | null;
  shareRate: number | null;
  saveRate: number | null;
  /** Views over reach: above 1 means people watch it again. */
  rewatch: number | null;
  skipRate: number | null;
  avgWatchMs: number | null;
  totalWatchMs: number | null;
  follows: number | null;
  profileVisits: number | null;
  followRate: number | null;
  visitRate: number | null;
}

export type RowKey = { [K in keyof PostRow]: PostRow[K] extends number | null ? K : never }[keyof PostRow];

const value = (v: number | undefined): number | null => v ?? null;
const ratio = (part: number | undefined, whole: number | undefined): number | null => (part === undefined || !whole ? null : part / whole);
const sum = (values: number[]): number => values.reduce((s, v) => s + v, 0);
const mean = (values: number[]): number | null => (values.length ? sum(values) / values.length : null);
const max = (values: number[]): number | null => (values.length ? Math.max(...values) : null);
const present = (rows: PostRow[], key: RowKey): number[] => rows.map((r) => r[key]).filter((v): v is number => v !== null);

const isTrial = (post: Post): boolean => post.sharedToFeed === false;

/**
 * Posts published in the last `days` days. Trial reels count unless `trials` is false: some are the
 * creator's own, some are copies another tool posted, and the API cannot tell which.
 */
export function postsInRange(posts: Post[], now: Date, days: number, trials: boolean): Post[] {
  const from = now.getTime() - days * DAY_MS;
  return posts.filter((p) => p.postedAt.getTime() >= from && (trials || !isTrial(p)));
}

export function postRow(post: Post, i: PostInsights): PostRow {
  return {
    id: post.id,
    caption: post.caption,
    permalink: post.permalink,
    kind: post.kind,
    surface: post.surface,
    postedAt: post.postedAt,
    trial: isTrial(post),
    reach: value(i.reach),
    views: value(i.views),
    likes: post.likes,
    comments: post.comments,
    saves: value(i.saved),
    shares: value(i.shares),
    er: engagementRate(post, i),
    shareRate: ratio(i.shares, i.reach),
    saveRate: ratio(i.saved, i.reach),
    rewatch: ratio(i.views, i.reach),
    skipRate: value(i.skipRate),
    avgWatchMs: value(i.avgWatchMs),
    totalWatchMs: value(i.totalWatchMs),
    follows: value(i.follows),
    profileVisits: value(i.profileVisits),
    followRate: ratio(i.follows, i.reach),
    visitRate: ratio(i.profileVisits, i.reach),
  };
}

export function postRows(posts: Post[], insightsById: Record<string, PostInsights>): PostRow[] {
  return posts.map((p) => postRow(p, insightsById[p.id] ?? {}));
}

/** The `n` rows with the highest value of `key` (the lowest, with `lowest`); rows without it are left out. */
export function topBy(rows: PostRow[], key: RowKey, n: number, lowest = false): PostRow[] {
  const sign = lowest ? -1 : 1;
  return rows
    .filter((r) => r[key] !== null)
    .sort((a, b) => sign * (b[key]! - a[key]!))
    .slice(0, n);
}

/** Sum of `part` over sum of `whole`, over the rows that have both. */
function pooled(rows: PostRow[], part: RowKey, whole: RowKey): number | null {
  const both = rows.filter((r) => r[part] !== null && r[whole] !== null);
  const total = sum(both.map((r) => r[whole]!));
  return total ? sum(both.map((r) => r[part]!)) / total : null;
}

export interface ReelSummary {
  count: number;
  avgWatchMs: number | null;
  bestAvgWatchMs: number | null;
  rewatch: number | null;
  totalWatchMs: number | null;
  topWatchMs: number | null;
  skipRate: number | null;
}

export function reelSummary(reels: PostRow[]): ReelSummary {
  const watch = present(reels, "avgWatchMs");
  const total = present(reels, "totalWatchMs");
  return {
    count: reels.length,
    avgWatchMs: mean(watch),
    bestAvgWatchMs: max(watch),
    rewatch: pooled(reels, "views", "reach"),
    totalWatchMs: total.length ? sum(total) : null,
    topWatchMs: max(total),
    skipRate: mean(present(reels, "skipRate")),
  };
}

export interface StaticSummary {
  count: number;
  er: number | null;
  followRate: number | null;
  visitRate: number | null;
  follows: number | null;
}

/** Images and carousels: the format that brings follows and profile visits. */
export function staticSummary(rows: PostRow[]): StaticSummary {
  const follows = present(rows, "follows");
  return {
    count: rows.length,
    er: mean(present(rows, "er")),
    followRate: pooled(rows, "follows", "reach"),
    visitRate: pooled(rows, "profileVisits", "reach"),
    follows: follows.length ? sum(follows) : null,
  };
}

export interface FormatStats {
  kind: MediaKind;
  posts: number;
  er: number | null;
  saveRate: number | null;
}

export function formatStats(rows: PostRow[], kinds: MediaKind[]): FormatStats[] {
  return kinds.map((kind) => {
    const of = rows.filter((r) => r.kind === kind);
    return { kind, posts: of.length, er: mean(present(of, "er")), saveRate: mean(present(of, "saveRate")) };
  });
}

// ---------- growth ----------

export interface FollowDay {
  date: string;
  follows: number;
  /** Null when Instagram gives only new follows (accounts under 100 followers, or the per-day request failed). */
  unfollows: number | null;
}

export function netSeries(days: FollowDay[]): DailyValue[] {
  return [...days]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((d) => ({ date: d.date, value: d.follows - (d.unfollows ?? 0) }));
}

/** Followers at the end of each day: today's count with the later days' net changes taken back. */
export function followerSeries(current: number, net: DailyValue[]): DailyValue[] {
  let after = 0;
  return [...net]
    .reverse()
    .map((d) => {
      const day = { date: d.date, value: current - after };
      after += d.value;
      return day;
    })
    .reverse();
}

export interface Velocity {
  /** Net growth of the last 7 days as a share of followers. */
  thisWeek: number;
  /** The same for the average earlier full week, or null without one. */
  priorWeeks: number | null;
  accelerating: boolean | null;
}

export function velocity(net: DailyValue[], followers: number): Velocity | null {
  if (net.length < WEEK || followers <= 0) return null;
  const values = net.map((d) => d.value);
  const thisWeek = sum(values.slice(-WEEK)) / followers;
  const weeks: number[] = [];
  for (let end = values.length - WEEK; end >= WEEK; end -= WEEK) weeks.push(sum(values.slice(end - WEEK, end)) / followers);
  const priorWeeks = mean(weeks);
  return { thisWeek, priorWeeks, accelerating: priorWeeks === null ? null : thisWeek > priorWeeks };
}

// ---------- reach ----------

export interface ReachSplit {
  followers: number;
  nonFollowers: number;
  nonFollowerShare: number | null;
}

export function reachSplit(b: Breakdown): ReachSplit {
  const followers = b.FOLLOWER ?? 0;
  const nonFollowers = b.NON_FOLLOWER ?? 0;
  return { followers, nonFollowers, nonFollowerShare: ratio(nonFollowers, followers + nonFollowers) };
}

export function reachByType(b: Breakdown): { type: string; reach: number }[] {
  return Object.entries(b)
    .filter(([, reach]) => reach > 0)
    .map(([type, reach]) => ({ type, reach }))
    .sort((a, b) => b.reach - a.reach);
}

// ---------- audience ----------

export const AGE_BANDS = ["13-17", "18-24", "25-34", "35-44", "45-54", "55-64", "65+"];
const GENDERS: Record<string, string> = { F: "Женщины", M: "Мужчины" };
/** Below this gap between two audiences' shares, the difference is noise. */
const GAP = 0.05;

/** Each audience's demographics for one key (age, gender, …); null where Instagram gave none. */
export type AudienceSplit = Record<Audience, Breakdown | null>;

export interface ShareRow {
  key: string;
  followers: number | null;
  reached: number | null;
  engaged: number | null;
}

export function shares(b: Breakdown): Breakdown {
  const total = sum(Object.values(b));
  return Object.fromEntries(Object.entries(b).map(([k, v]) => [k, total ? v / total : 0]));
}

export function shareRows(split: AudienceSplit, keys: string[]): ShareRow[] {
  const of = (b: Breakdown | null) => (b ? shares(b) : null);
  const [followers, reached, engaged] = [of(split.followers), of(split.reached), of(split.engaged)];
  return keys.map((key) => ({
    key,
    followers: followers ? (followers[key] ?? 0) : null,
    reached: reached ? (reached[key] ?? 0) : null,
    engaged: engaged ? (engaged[key] ?? 0) : null,
  }));
}

/** Each audience cut down to `keys`, e.g. gender without "U" (not given), so shares are among people who said. */
export function only(split: AudienceSplit, keys: string[]): AudienceSplit {
  const cut = (b: Breakdown | null) => b && Object.fromEntries(Object.entries(b).filter(([k]) => keys.includes(k)));
  return { followers: cut(split.followers), reached: cut(split.reached), engaged: cut(split.engaged) };
}

/** The `n` biggest places: by followers first, then places that only engage. */
export function topKeys(split: AudienceSplit, n: number): string[] {
  const ranked = (b: Breakdown | null) => Object.entries(b ?? {}).sort((a, b) => b[1] - a[1]).map(([k]) => k);
  return [...new Set([...ranked(split.followers), ...ranked(split.engaged)])].slice(0, n);
}

const pct = (x: number): string => `${Math.round(x * 100)}%`;

type Full = { key: string; followers: number; reached: number | null; engaged: number };

/** Rows where both followers and engaged are known: the base every takeaway compares against. */
function comparable(split: AudienceSplit): Full[] {
  if (!split.followers || !split.engaged) return [];
  const keys = [...new Set([...Object.keys(split.followers), ...Object.keys(split.engaged)])];
  return shareRows(split, keys) as Full[];
}

/** The row with the largest positive `gap`, or null when none passes `min`. */
function largest<T>(rows: T[], gap: (row: T) => number | null, min: number): T | null {
  let best: T | null = null;
  let bestGap = min;
  for (const row of rows) {
    const g = gap(row);
    if (g !== null && g > bestGap) [best, bestGap] = [row, g];
  }
  return best;
}

function ageTakeaways(age: Full[]): string[] {
  const out: string[] = [];
  const engaged = largest(age.filter((r) => r.followers >= GAP), (r) => r.engaged - r.followers, 0.03);
  if (engaged) out.push(`Самая вовлечённая аудитория — ${engaged.key}: ${pct(engaged.followers)} подписчиков, но ${pct(engaged.engaged)} всего вовлечения.`);
  const cold = largest(age.filter((r) => r.reached !== null && r.reached >= 0.15), (r) => r.reached! - r.engaged, GAP);
  if (cold) out.push(`Много охвата в ${cold.key} (${pct(cold.reached!)} охвата), но вовлекаются слабее: ${pct(cold.engaged)} вовлечения.`);
  const fresh = largest(age.filter((r) => r.reached !== null && r.engaged >= r.followers), (r) => r.reached! - r.followers, GAP - 0.001);
  if (fresh) out.push(`Контент приводит новых зрителей ${fresh.key}: ${pct(fresh.reached!)} охвата при ${pct(fresh.followers)} подписчиков, и они вовлекаются.`);
  return out;
}

function genderTakeaway(gender: Full[]): string[] {
  const rows = gender.filter((r) => GENDERS[r.key] && r.followers >= 0.1);
  const g = largest(rows, (r) => Math.abs(r.engaged - r.followers), 0.1 - 0.001);
  if (!g) return [];
  const side = g.engaged > g.followers ? "выше" : "ниже";
  return [`${GENDERS[g.key]} — ${pct(g.followers)} подписчиков, но ${pct(g.engaged)} вовлечённых: вовлекаются ${side} своей доли.`];
}

function cityTakeaway(city: AudienceSplit): string[] {
  if (!city.engaged) return [];
  const [top] = Object.entries(shares(city.engaged)).sort((a, b) => b[1] - a[1]);
  // Instagram names a city with its region: "Minsk, Minsk Region".
  return top && top[1] >= 0.1 ? [`${top[0].split(",")[0]} — главный город по вовлечению (${pct(top[1])} вовлечённых).`] : [];
}

/** Plain-language notes on where engagement and reach pull away from the follower base. */
export function takeaways(age: AudienceSplit, gender: AudienceSplit, city: AudienceSplit): string[] {
  return [...ageTakeaways(comparable(age)), ...genderTakeaway(comparable(gender)), ...cityTakeaway(city)];
}
