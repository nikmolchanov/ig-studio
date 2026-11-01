// Hashtags: for each tag, the posts that carried it and how they did against
// the account's norm, so a tag that rides with strong posts stands apart from one that rides with weak ones.
import { median, type RankedPost } from "./metrics.ts";

export interface HashtagRow {
  tag: string;
  posts: number;
  /** Median multiple of the posts with the tag. */
  multiple: number | null;
  /** Median multiple of the posts without it; the tag's lift is multiple over this. */
  without: number | null;
  lift: number | null;
  medianReach: number | null;
  medianViews: number | null;
  /** Median of (shares + saves) over reach of the posts with the tag. */
  saveShareRate: number | null;
  /** Under three posts a tag's numbers are mostly chance. */
  reliable: boolean;
  lastUsed: Date;
}

const RELIABLE_POSTS = 3;

/** The post's hashtags, lower case, each once; # followed by letters, digits and _. */
export function hashtagsOf(caption: string): string[] {
  return [...new Set([...caption.matchAll(/#([\p{L}\p{N}_]+)/gu)].map((m) => m[1]!.toLowerCase()))];
}

const nonNull = (values: (number | null | undefined)[]) => values.filter((v): v is number => v != null);

/** Shares and saves over reach; null when Instagram gave neither, or no reach. */
function rateOf(r: RankedPost): number | null {
  const { reach, shares, saved } = r.insights;
  if (!reach || (shares === undefined && saved === undefined)) return null;
  return ((shares ?? 0) + (saved ?? 0)) / reach;
}

function tagRow(tag: string, withTag: RankedPost[], rows: RankedPost[]): HashtagRow {
  const others = rows.filter((r) => !withTag.includes(r));
  const multiple = median(nonNull(withTag.map((r) => r.multiple)));
  const without = median(nonNull(others.map((r) => r.multiple)));
  return {
    tag,
    posts: withTag.length,
    multiple,
    without,
    lift: multiple !== null && without ? multiple / without : null,
    medianReach: median(nonNull(withTag.map((r) => r.insights.reach))),
    medianViews: median(nonNull(withTag.map((r) => r.insights.views))),
    saveShareRate: median(nonNull(withTag.map(rateOf))),
    reliable: withTag.length >= RELIABLE_POSTS,
    lastUsed: new Date(Math.max(...withTag.map((r) => r.post.postedAt.getTime()))),
  };
}

/** A tag without a lift sorts below one whose lift is zero. */
const liftOf = (r: HashtagRow) => r.lift ?? -1;

/** Reliable tags first, then by lift, then by how many posts carried them. */
const byStrength = (a: HashtagRow, b: HashtagRow) => Number(b.reliable) - Number(a.reliable) || liftOf(b) - liftOf(a) || b.posts - a.posts;

/** Every tag of the posts with its numbers, reliable tags first, the strongest lift first. */
export function hashtagRows(rows: RankedPost[]): HashtagRow[] {
  const byTag = new Map<string, RankedPost[]>();
  for (const r of rows) for (const tag of hashtagsOf(r.post.caption)) byTag.set(tag, [...(byTag.get(tag) ?? []), r]);
  return [...byTag].map(([tag, withTag]) => tagRow(tag, withTag, rows)).sort(byStrength);
}

/** How many tags the posts carry, against how they did: the playbook's 1–5 rule, checked on this account. */
export function tagCountBands(rows: RankedPost[]): { band: string; posts: number; multiple: number | null }[] {
  const bands: [string, (n: number) => boolean][] = [["0", (n) => n === 0], ["1–5", (n) => n >= 1 && n <= 5], ["6–10", (n) => n >= 6 && n <= 10], ["11+", (n) => n > 10]];
  return bands.map(([band, fits]) => {
    const inBand = rows.filter((r) => fits(hashtagsOf(r.post.caption).length));
    return { band, posts: inBand.length, multiple: median(nonNull(inBand.map((r) => r.multiple))) };
  });
}
