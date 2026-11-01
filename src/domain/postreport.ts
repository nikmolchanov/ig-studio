// One post up close: each number against the norm of the account's posts of
// the same format, its place among them, and how its views grew hour by hour against the others'.
import type { PostRow, RowKey } from "./analytics.ts";
import { median } from "./metrics.ts";
import type { ViewSnapshot } from "./types.ts";
import { viewsAtAge } from "./virality.ts";

export type Format = "num" | "pct" | "ms" | "times";

export interface Comparison {
  key: RowKey;
  label: string;
  format: Format;
  value: number | null;
  /** Median of the other posts of the same format. */
  norm: number | null;
  ratio: number | null;
}

type Metric = [key: RowKey, label: string, format: Format];

const REEL_METRICS: Metric[] = [
  ["views", "Просмотры", "num"],
  ["reach", "Охват", "num"],
  ["likes", "Лайки", "num"],
  ["comments", "Комм.", "num"],
  ["saves", "Сохр.", "num"],
  ["shares", "Репосты", "num"],
  ["er", "ER", "pct"],
  ["skipRate", "Skip rate", "pct"],
  ["avgWatchMs", "Ср. просмотр", "ms"],
  ["rewatch", "Пересмотры", "times"],
];
const FEED_METRICS: Metric[] = [
  ["reach", "Охват", "num"],
  ["likes", "Лайки", "num"],
  ["comments", "Комм.", "num"],
  ["saves", "Сохр.", "num"],
  ["shares", "Репосты", "num"],
  ["er", "ER", "pct"],
  ["follows", "Подписки", "num"],
  ["profileVisits", "Визиты", "num"],
];
/** Hours after posting the growth curve is read at. */
export const CURVE_HOURS = [1, 3, 6, 12, 24, 48, 72, 168];

const peersOf = (row: PostRow, rows: PostRow[]) => rows.filter((r) => r.surface === row.surface && r.id !== row.id);
const numberOf = (r: PostRow, key: RowKey) => r[key];

/** Each of the format's numbers against the median of the other posts of that format. */
export function comparisons(row: PostRow, rows: PostRow[]): Comparison[] {
  const peers = peersOf(row, rows);
  return (row.surface === "REELS" ? REEL_METRICS : FEED_METRICS).map(([key, label, format]) => {
    const value = numberOf(row, key);
    const norm = median(peers.map((p) => numberOf(p, key)).filter((v): v is number => v !== null));
    return { key, label, format, value, norm, ratio: value !== null && norm ? value / norm : null };
  });
}

/** The post's place by views (reach for feed posts) among the posts of its format, 1 the first. */
export function rank(row: PostRow, rows: PostRow[]): { place: number; of: number } | null {
  const key: RowKey = row.surface === "REELS" ? "views" : "reach";
  const mine = row[key];
  if (mine === null) return null;
  const same = rows.filter((r) => r.surface === row.surface);
  return { place: same.filter((r) => (r[key] ?? -1) > mine).length + 1, of: same.length };
}

/** Views at each age the app has snapshots for, and the median of other posts at that age. */
export function growthCurve(row: PostRow, rows: PostRow[], snapshots: ViewSnapshot[]): { hours: number; views: number | null; norm: number | null }[] {
  const byPost = new Map<string, ViewSnapshot[]>();
  for (const s of snapshots) byPost.set(s.postId, [...(byPost.get(s.postId) ?? []), s]);
  const at = (r: PostRow, hours: number) => viewsAtAge(byPost.get(r.id) ?? [], r.postedAt, hours);
  const peers = peersOf(row, rows);
  return CURVE_HOURS.map((hours) => ({
    hours,
    views: byPost.has(row.id) ? at(row, hours) : null,
    norm: median(peers.filter((p) => byPost.has(p.id)).map((p) => at(p, hours)).filter((v): v is number => v !== null)),
  }));
}
