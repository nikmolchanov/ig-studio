// A reel that took off wants a follow-up within a day or two, while the audience it reached still
// remembers it (the playbook's rule; the audit asks for it at 3× the median, in 24–48 hours).
import { isSafari, localDay, type Known } from "./checks.ts";
import type { RankedPost } from "./metrics.ts";
import { THRESHOLDS } from "./playbook.ts";

const HOUR_MS = 3_600_000;
/** The follow-up window after a hit is published. */
const WINDOW_HOURS = 48;

export interface Hit {
  post: RankedPost["post"];
  multiple: number;
  views: number | null;
  /** When the follow-up window closes. */
  deadline: Date;
  hoursLeft: number;
  /** The first day up to the deadline without a reel (local midnight), or null when every day has one. */
  freeDay: Date | null;
  /** Outside the main series: a follow-up goes out as a trial reel. */
  safari: boolean;
  /** Only non-followers have seen it so far. */
  trial: boolean;
}

const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

/** The first local day from `from`'s day to `until`'s day that no reel takes; null when there is none or `until` has passed. */
export function freeDay(from: Date, until: Date, known: Known[]): Date | null {
  if (until <= from) return null;
  const taken = new Set(known.filter((k) => k.reel).map((k) => localDay(k.at)));
  for (let day = midnight(from); day <= until; day = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1)) {
    if (!taken.has(localDay(day))) return day;
  }
  return null;
}

/** Reels of the last 48 hours at 3× the account's norm or more, the strongest first. */
export function hitsToFollow(rows: RankedPost[], now: Date, known: Known[]): Hit[] {
  return rows
    .filter((r) => r.multiple !== null && r.multiple >= THRESHOLDS.signalMultiple && now.getTime() - r.post.postedAt.getTime() <= WINDOW_HOURS * HOUR_MS)
    .sort((a, b) => b.multiple! - a.multiple!)
    .map((r) => {
      const deadline = new Date(r.post.postedAt.getTime() + WINDOW_HOURS * HOUR_MS);
      return {
        post: r.post,
        multiple: r.multiple!,
        views: r.insights.views ?? null,
        deadline,
        hoursLeft: Math.max(0, Math.round((deadline.getTime() - now.getTime()) / HOUR_MS)),
        freeDay: freeDay(now, deadline, known),
        safari: isSafari(r.post.caption),
        trial: r.post.sharedToFeed === false,
      };
    });
}
