// Profile analytics, one tab per request.
// Instagram keeps account numbers (reach, follows, taps) for at least the 90 days the page offers.
import type express from "express";
import { z } from "zod";
import {
  AGE_BANDS,
  followerSeries,
  formatStats,
  netSeries,
  only,
  postRows,
  postsInRange,
  reachByType,
  reachSplit,
  reelSummary,
  shareRows,
  staticSummary,
  takeaways,
  topBy,
  topKeys,
  velocity,
  type AudienceSplit,
  type FollowDay,
} from "../domain/analytics.ts";
import { bestTimes } from "../domain/metrics.ts";
import type { Audience, Breakdown, DemographicKey } from "../domain/types.ts";
import type { InstagramSource, TotalBreakdown, TotalMetric } from "../instagram/source.ts";
import type { Context } from "./context.ts";
import { asBadRequest, BadRequest } from "./http.ts";

const DAY_MS = 86_400_000;
const POSTS = 100;
const TOP = 5;
const REEL_TOP = 6;
const PLACES = 6;
/** Account numbers change slowly, and the growth tab alone asks once per day of the period (up to 90 times). */
const CACHE_MS = 30 * 60_000;
/** Instagram finalises a day's follows and unfollows within about a week; after eight days a day is closed. */
const CLOSED_AFTER_MS = 8 * DAY_MS;
const AUDIENCES: Audience[] = ["followers", "reached", "engaged"];
/** Most accounts leave gender unset ("U"); shares are taken among those who set it. */
const GENDERS = ["F", "M"];

const querySchema = z.object({
  days: z.enum(["7", "14", "30", "90"]).default("30").transform(Number),
  trials: z.enum(["1", "0"]).default("1").transform((v) => v === "1"),
});

/** Account totals and demographics, remembered per source, so a new token starts with nothing. Failures are not remembered. */
class AccountCache {
  private readonly bySource = new WeakMap<InstagramSource, Map<string, { at: number; value: Promise<Breakdown> }>>();
  private readonly now: () => Date;

  constructor(now: () => Date) {
    this.now = now;
  }

  get(source: InstagramSource, key: string, load: () => Promise<Breakdown>): Promise<Breakdown> {
    const cache = this.bySource.get(source) ?? new Map();
    this.bySource.set(source, cache);
    const at = this.now().getTime();
    const hit = cache.get(key);
    if (hit && at - hit.at < CACHE_MS) return hit.value;
    const value = load();
    cache.set(key, { at, value });
    value.catch(() => cache.delete(key));
    return value;
  }
}

interface Account {
  source: InstagramSource;
  total(metric: TotalMetric, breakdown: TotalBreakdown, since: Date, until: Date): Promise<Breakdown>;
  demographics(audience: Audience, key: DemographicKey): Promise<Breakdown>;
}

interface Query {
  days: number;
  /** Whether trial reels count in the post tabs. */
  trials: boolean;
}

type Tab = (ctx: Context, query: Query, account: Account) => Promise<object>;

/** The account-level period: whole UTC days up to today. */
function accountWindow(now: Date, days: number): { since: Date; until: Date } {
  const until = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  return { since: new Date(until.getTime() - days * DAY_MS), until };
}

/** A day's follows and unfollows, from the database once Instagram has closed the day. */
async function followDay(ctx: Context, account: Account, accountId: string, from: Date): Promise<Breakdown> {
  const until = new Date(from.getTime() + DAY_MS);
  const key = `${accountId}|follows_and_unfollows|${from.toISOString().slice(0, 10)}`;
  const kept = ctx.store.closedTotal(key);
  if (kept) return kept;
  const value = await account.total("follows_and_unfollows", "follow_type", from, until);
  if (ctx.now().getTime() - until.getTime() >= CLOSED_AFTER_MS) ctx.store.saveClosedTotal(key, value);
  return value;
}

/** Follows and unfollows of each day: Instagram gives unfollows only as a total, so one question per day. */
function followDays(ctx: Context, account: Account, accountId: string, since: Date, days: number): Promise<FollowDay[]> {
  return Promise.all(
    Array.from({ length: days }, async (_, i) => {
      const from = new Date(since.getTime() + i * DAY_MS);
      const b = await followDay(ctx, account, accountId, from);
      return { date: from.toISOString().slice(0, 10), follows: b.FOLLOWER ?? 0, unfollows: b.NON_FOLLOWER ?? 0 };
    }),
  );
}

/** New follows alone, for accounts Instagram gives no unfollows for. */
async function newFollowsOnly(ctx: Context, account: Account, days: number): Promise<FollowDay[]> {
  const daily = await account.source.accountDaily("follower_count", days, ctx.now()).catch(() => []);
  return daily.map((d) => ({ date: d.date, follows: d.value, unfollows: null }));
}

const growth: Tab = async (ctx, { days }, account) => {
  const { since, until } = accountWindow(ctx.now(), days);
  const profile = await account.source.profile();
  const [follows, taps] = await Promise.all([
    followDays(ctx, account, profile.id, since, days).catch(() => null),
    account.total("profile_links_taps", "contact_button_type", since, until).catch(() => null),
  ]);
  const net = follows && netSeries(follows);
  return {
    followers: profile.followers,
    days: follows ?? (await newFollowsOnly(ctx, account, days)),
    series: net ? followerSeries(profile.followers, net) : ctx.store.followerHistory().slice(-days),
    velocity: net && velocity(net, profile.followers),
    taps,
  };
};

const reach: Tab = async (ctx, { days }, account) => {
  const { since, until } = accountWindow(ctx.now(), days);
  const [split, byType, daily] = await Promise.all([
    account.total("reach", "follow_type", since, until).then(reachSplit, () => null),
    account.total("reach", "media_product_type", since, until).then(reachByType, () => null),
    account.source.accountDaily("reach", days, ctx.now()).catch(() => []),
  ]);
  return { split, byType, daily };
};

/** This month's demographics; the period does not apply, Instagram offers only this week or this month. */
const audience: Tab = async (_ctx, _query, account) => {
  const split = async (key: DemographicKey): Promise<AudienceSplit> => {
    const values = await Promise.all(AUDIENCES.map((a) => account.demographics(a, key).catch(() => null)));
    return { followers: values[0]!, reached: values[1]!, engaged: values[2]! };
  };
  const [age, gender, country, city] = await Promise.all((["age", "gender", "country", "city"] as const).map(split));
  return {
    age: shareRows(age!, AGE_BANDS),
    gender: shareRows(only(gender!, GENDERS), GENDERS),
    country: shareRows(country!, topKeys(country!, PLACES)),
    city: shareRows(city!, topKeys(city!, PLACES)),
    takeaways: takeaways(age!, only(gender!, GENDERS), city!),
  };
};

async function rowsOf(ctx: Context, { days, trials }: Query, account: Account) {
  const posts = postsInRange(await account.source.posts(POSTS), ctx.now(), days, trials);
  const insights = await ctx.insights(posts);
  return { posts, insights, rows: postRows(posts, insights) };
}

const content: Tab = async (ctx, query, account) => {
  const { rows } = await rowsOf(ctx, query, account);
  return { rows, topEr: topBy(rows, "er", TOP), topShares: topBy(rows, "shareRate", TOP), topSaves: topBy(rows, "saveRate", TOP), weakest: topBy(rows, "er", TOP, true) };
};

const reels: Tab = async (ctx, query, account) => {
  const rows = (await rowsOf(ctx, query, account)).rows.filter((r) => r.surface === "REELS");
  return { rows, summary: reelSummary(rows), rewatch: topBy(rows, "rewatch", REEL_TOP), hooks: topBy(rows, "skipRate", REEL_TOP, true) };
};

const posts: Tab = async (ctx, query, account) => {
  const rows = (await rowsOf(ctx, query, account)).rows.filter((r) => r.surface === "FEED");
  return {
    rows,
    summary: staticSummary(rows),
    saves: topBy(rows, "saveRate", TOP),
    converters: topBy(rows, "followRate", TOP),
    formats: formatStats(rows, ["CAROUSEL_ALBUM", "IMAGE"]),
  };
};

const timing: Tab = async (ctx, query, account) => {
  const { posts, insights } = await rowsOf(ctx, query, account);
  return { slots: bestTimes(posts, insights) };
};

const TABS: Record<string, Tab> = { growth, reach, audience, content, reels, posts, timing };

export function registerAnalyticsRoutes(app: express.Express, ctx: Context): void {
  const cache = new AccountCache(ctx.now);

  app.get("/api/analytics/:tab", async (req, res) => {
    if (!Object.hasOwn(TABS, req.params.tab)) throw new BadRequest(`Нет вкладки «${req.params.tab}»`);
    const query = asBadRequest(() => querySchema.parse({ days: req.query.days, trials: req.query.trials }));
    const source = ctx.source();
    const account: Account = {
      source,
      total: (metric, breakdown, since, until) =>
        cache.get(source, `${metric}|${breakdown}|${since.getTime()}|${until.getTime()}`, () => source.accountTotal(metric, breakdown, since, until)),
      demographics: (who, key) => cache.get(source, `${who}|${key}`, () => source.demographics(who, key)),
    };
    res.json({ live: source.live, range: query.days, trials: query.trials, ...(await TABS[req.params.tab]!(ctx, query, account)) });
  });
}
