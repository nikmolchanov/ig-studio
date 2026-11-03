// Virality and topic trends for the account's own posts. Pure functions; terms are in GLOSSARY.md.
//
// Every number is relative to the creator's own normal: a reel is judged against the same account's
// typical reel, never against raw view counts.
import { median, performance } from "./metrics.ts";
import { THRESHOLDS } from "./playbook.ts";
import { indexTopics } from "./topics.ts";
import type { Post, PostInsights, Surface, ViewSnapshot } from "./types.ts";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
export const MATURE_HOURS = 48;
export const NORMAL_WINDOW = 20;
export const BREAKOUT_X = THRESHOLDS.breakoutMultiple;
export const HOT_X = THRESHOLDS.signalMultiple;
const HOT_DAYS = 14;
const RECENT_DAYS = 30;
const SECOND_LIFE_DAYS = 60;
const MIN_COMPARABLES = 3;
/** Pseudo-posts at ×1 added to every group, so one lucky post does not make a topic a winner. */
const PRIOR_POSTS = 2;
// Playbook reference points, kept in playbook.ts.
const TYPICAL_SKIP = THRESHOLDS.skipTypical;
const GOOD_SKIP = THRESHOLDS.skipStrong;
const TYPICAL_SHARES_PER_LIKE = THRESHOLDS.sharesPerLikeTypical;

export type Level = "low" | "medium" | "high" | "very_high";
export type Signal = "views" | "pace" | "shares" | "saves" | "comments" | "skip";

/** One signal's part in the score: its raw value, how it compares with the account, and the points it adds. */
export interface Driver {
  signal: Signal;
  value: number;
  vsNormal: number | null;
  points: number;
}

export interface PostVirality {
  post: Post;
  insights: PostInsights;
  ageHours: number;
  /** Older than 48 hours: its numbers have mostly settled. */
  mature: boolean;
  /** Views (else reach, else likes) over the account's normal for this surface. */
  multiple: number | null;
  /** Views now over the median of other posts at the same age. Needs snapshots. */
  pace: number | null;
  /** Views per hour between the last two snapshots. */
  velocity: number | null;
  score: number;
  level: Level;
  breakout: boolean;
  drivers: Driver[];
  topics: string[];
}

export type Trend = "rising" | "falling" | "steady" | "new";

/** How posts sharing one topic or trait do against the account's normal. */
export interface Lift {
  key: string;
  label: string;
  posts: number;
  /** Shrunk geometric mean of the posts' multiples; 1 = the account's normal. */
  lift: number;
  breakouts: number;
  /** Last 30 days compared with before; "new" when there is nothing before. */
  trend: Trend;
  lastPostedDaysAgo: number;
  /** Up to three of the group's posts, highest multiple first. */
  examples: PostRef[];
}

/** A post a finding is about, enough to name it and link to it. */
export interface PostRef {
  id: string;
  permalink: string;
  title: string;
  multiple: number | null;
}

/** One recommendation and the posts it is about. */
export interface Tip {
  text: string;
  posts: PostRef[];
}

export interface HotPost {
  post: Post;
  multiple: number;
  followUpBy: Date;
  topics: string[];
}

export interface ViralityReport {
  generatedAt: Date;
  normals: Partial<Record<Surface | "ALL", number>>;
  breakoutRate: number | null;
  posts: PostVirality[];
  topics: Lift[];
  traits: Lift[];
  hotStreak: HotPost[];
  secondLife: PostVirality[];
  recommendations: Tip[];
}

export interface AnalyzeInput {
  posts: Post[];
  insights: Record<string, PostInsights>;
  snapshots?: ViewSnapshot[];
  now: Date;
}

function ageHours(post: Post, now: Date): number {
  return (now.getTime() - post.postedAt.getTime()) / HOUR_MS;
}

const clip = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

/** The account's normal per surface: median of the latest 20 posts older than 48 hours. */
export function normals(posts: Post[], insights: Record<string, PostInsights>, now: Date): ViralityReport["normals"] {
  const mature = posts
    .filter((p) => ageHours(p, now) >= MATURE_HOURS)
    .sort((a, b) => b.postedAt.getTime() - a.postedAt.getTime());
  const of = (list: Post[]) => median(list.slice(0, NORMAL_WINDOW).map((p) => performance(p, insights[p.id] ?? {})));
  const result: ViralityReport["normals"] = {};
  const all = of(mature);
  if (all) result.ALL = all;
  for (const surface of new Set(mature.map((p) => p.surface))) {
    const value = of(mature.filter((p) => p.surface === surface));
    if (value) result[surface] = value;
  }
  return result;
}

/** Views of a post at a given age, interpolated between snapshots (and zero at posting time). */
export function viewsAtAge(snapshots: ViewSnapshot[], postedAt: Date, hours: number): number | null {
  const target = postedAt.getTime() + hours * HOUR_MS;
  const points = [{ t: postedAt.getTime(), v: 0 }, ...snapshots.map((s) => ({ t: s.at.getTime(), v: s.views }))].sort((a, b) => a.t - b.t);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    if (target >= a.t && target <= b.t) return b.t === a.t ? b.v : a.v + ((b.v - a.v) * (target - a.t)) / (b.t - a.t);
  }
  return null;
}

/** Snapshots of every post in time order, with posting times, for comparing posts at the same age. */
interface History {
  byPost: Map<string, ViewSnapshot[]>;
  posted: Map<string, Date>;
}

function historyOf(posts: Post[], snapshots: ViewSnapshot[]): History {
  const byPost = new Map<string, ViewSnapshot[]>();
  for (const s of [...snapshots].sort((a, b) => a.at.getTime() - b.at.getTime())) byPost.set(s.postId, [...(byPost.get(s.postId) ?? []), s]);
  return { byPost, posted: new Map(posts.map((p) => [p.id, p.postedAt])) };
}

/** Views per hour between the last two snapshots of a post. */
function velocityOf(own: ViewSnapshot[]): number | null {
  const last = own.at(-1);
  const prev = own.at(-2);
  if (!last || !prev || last.at <= prev.at) return null;
  return (last.views - prev.views) / ((last.at.getTime() - prev.at.getTime()) / HOUR_MS);
}

/** Views now over the median views of other posts at the same age; null with fewer than three to compare. */
function paceOf(post: Post, views: number, age: number, history: History): number | null {
  const comparables = [...history.byPost]
    .filter(([id]) => id !== post.id)
    .map(([id, snaps]) => viewsAtAge(snaps, history.posted.get(id)!, age) ?? 0)
    .filter((v) => v > 0);
  const base = comparables.length >= MIN_COMPARABLES ? median(comparables) : null;
  return base ? views / base : null;
}

export function level(score: number): Level {
  if (score >= 75) return "very_high";
  if (score >= 55) return "high";
  if (score >= 35) return "medium";
  return "low";
}

interface Rates {
  shares?: number;
  saves?: number;
  comments?: number;
}

function rates(post: Post, insights: PostInsights): Rates {
  const likes = Math.max(post.likes, 1);
  const r: Rates = { comments: post.comments / likes };
  if (insights.shares !== undefined) r.shares = insights.shares / likes;
  if (insights.saved !== undefined && insights.reach) r.saves = insights.saved / insights.reach;
  return r;
}

/** log2 of a rate against the account's median rate, smoothed so zeros do not explode. */
function rateLift(value: number, normal: number | null): number | null {
  if (normal === null) return null;
  const eps = Math.max(normal * 0.1, 1e-4);
  return (value + eps) / (normal + eps);
}

const WEIGHTS: Record<Signal, number> = { views: 14, pace: 14, shares: 8, saves: 5, comments: 3, skip: 10 };

function scoreDrivers(drivers: Driver[]): number {
  return Math.round(clip(50 + drivers.reduce((sum, d) => sum + d.points, 0), 0, 100));
}

function ratioDriver(signal: Signal, value: number, vsNormal: number | null, hi = 2): Driver {
  const points = vsNormal === null ? 0 : WEIGHTS[signal] * clip(Math.log2(vsNormal), -2, hi);
  return { signal, value, vsNormal, points: Math.round(points * 10) / 10 };
}

function skipDriver(skipRate: number): Driver {
  const points = WEIGHTS.skip * clip((TYPICAL_SKIP - skipRate) / (TYPICAL_SKIP - GOOD_SKIP), -1, 1.5);
  return { signal: "skip", value: skipRate, vsNormal: null, points: Math.round(points * 10) / 10 };
}

type NormalRates = Record<keyof Rates, number | null>;

/** The reach driver first, then every engagement signal the post has. */
function driversOf(post: Post, insights: PostInsights, reach: Driver, normal: NormalRates): Driver[] {
  const r = rates(post, insights);
  const drivers = [reach];
  if (r.shares !== undefined) drivers.push(ratioDriver("shares", r.shares, rateLift(r.shares, normal.shares)));
  if (r.saves !== undefined) drivers.push(ratioDriver("saves", r.saves, rateLift(r.saves, normal.saves)));
  drivers.push(ratioDriver("comments", r.comments!, rateLift(r.comments!, normal.comments)));
  if (insights.skipRate !== undefined) drivers.push(skipDriver(insights.skipRate));
  return drivers;
}

/** What every post is compared with: the account's normals, its median rates and its view history. */
interface Baseline {
  normals: ViralityReport["normals"];
  rates: NormalRates;
  history: History;
}

function baselineOf(input: AnalyzeInput): Baseline {
  const { posts, insights, now } = input;
  const all = posts.filter((p) => ageHours(p, now) >= MATURE_HOURS).map((p) => rates(p, insights[p.id] ?? {}));
  const medianOf = (key: keyof Rates) => median(all.flatMap((r) => (r[key] === undefined ? [] : [r[key]!])));
  return {
    normals: normals(posts, insights, now),
    rates: { shares: medianOf("shares"), saves: medianOf("saves"), comments: medianOf("comments") },
    history: historyOf(posts, input.snapshots ?? []),
  };
}

function normalFor(normals: ViralityReport["normals"], surface: Surface): number | null {
  return normals[surface] ?? normals.ALL ?? null;
}

/** A young post is judged by its pace when there is one: raw views undercount it. */
function reachMultiple(p: { mature: boolean; pace: number | null; multiple: number | null }): number | null {
  return !p.mature && p.pace !== null ? p.pace : p.multiple;
}

function scorePost(post: Post, input: AnalyzeInput, baseline: Baseline, topics: string[]): PostVirality {
  const insights = input.insights[post.id] ?? {};
  const value = performance(post, insights);
  const base = normalFor(baseline.normals, post.surface);
  const age = ageHours(post, input.now);
  const reach = { mature: age >= MATURE_HOURS, pace: paceOf(post, value, age, baseline.history), multiple: base ? value / base : null };
  const driver = reach.mature || reach.pace === null ? ratioDriver("views", value, reach.multiple, 3) : ratioDriver("pace", value, reach.pace, 3);
  const drivers = driversOf(post, insights, driver, baseline.rates);
  const score = scoreDrivers(drivers);
  const velocity = velocityOf(baseline.history.byPost.get(post.id) ?? []);
  const breakout = (reachMultiple(reach) ?? 0) >= BREAKOUT_X;
  return { post, insights, ageHours: Math.round(age), ...reach, velocity, score, level: level(score), breakout, drivers, topics };
}

/** Scores every post 0–100 from its reach against normal, then shares, saves, comments and skip rate. */
export function scorePosts(input: AnalyzeInput, topicsByPost: Map<string, string[]> = new Map()): PostVirality[] {
  const baseline = baselineOf(input);
  return input.posts.map((post) => scorePost(post, input, baseline, topicsByPost.get(post.id) ?? []));
}

/** Lift of a group of posts: the geometric mean of their multiples, pulled toward ×1 by PRIOR_POSTS. */
export function groupLift(multiples: number[]): number {
  const logs = multiples.filter((m) => m > 0).map(Math.log2);
  return 2 ** (logs.reduce((a, b) => a + b, 0) / (logs.length + PRIOR_POSTS));
}

function trendOf(rows: PostVirality[], now: Date): Trend {
  const cutoff = now.getTime() - RECENT_DAYS * DAY_MS;
  const recent = rows.filter((r) => r.post.postedAt.getTime() >= cutoff).map((r) => r.multiple!);
  const older = rows.filter((r) => r.post.postedAt.getTime() < cutoff).map((r) => r.multiple!);
  if (older.length === 0) return "new";
  if (recent.length === 0) return "steady";
  const change = groupLift(recent) / groupLift(older);
  return change >= 1.25 ? "rising" : change <= 0.8 ? "falling" : "steady";
}

const EXAMPLES = 3;

function refOf(post: Post, multiple: number | null): PostRef {
  return { id: post.id, permalink: post.permalink, title: headline(post), multiple };
}

function examplesOf(rows: PostVirality[]): PostRef[] {
  return [...rows]
    .sort((a, b) => b.multiple! - a.multiple!)
    .slice(0, EXAMPLES)
    .map((r) => refOf(r.post, r.multiple));
}

function lifts(groups: Map<string, PostVirality[]>, label: (key: string) => string, now: Date, minPosts: number): Lift[] {
  return [...groups]
    .filter(([, rows]) => rows.length >= minPosts)
    .map(([key, rows]) => ({
      key,
      label: label(key),
      posts: rows.length,
      lift: Math.round(groupLift(rows.map((r) => r.multiple!)) * 100) / 100,
      breakouts: rows.filter((r) => r.breakout).length,
      trend: trendOf(rows, now),
      lastPostedDaysAgo: Math.floor((now.getTime() - Math.max(...rows.map((r) => r.post.postedAt.getTime()))) / DAY_MS),
      examples: examplesOf(rows),
    }))
    .sort((a, b) => b.lift - a.lift || b.posts - a.posts);
}

const TRAIT_LABELS: Record<string, string> = {
  "surface:REELS": "Рилс",
  "surface:FEED": "Пост в ленте",
  "caption:blank": "Без подписи",
  "caption:short": "Короткая подпись (до 125 знаков)",
  "caption:long": "Длинная подпись",
  "hashtags:0": "Без хэштегов",
  "hashtags:1-5": "1–5 хэштегов",
  "hashtags:6+": "6+ хэштегов",
  "day:weekend": "Выходные",
  "day:weekday": "Будни",
  "opening:question": "Первая строка — вопрос",
  "opening:number": "Число в первой строке",
  "opening:plain": "Первая строка без вопроса и чисел",
};

function captionKind(caption: string): string {
  if (caption.length === 0) return "blank";
  return caption.length < 125 ? "short" : "long";
}

function hashtagKind(count: number): string {
  if (count === 0) return "0";
  return count <= 5 ? "1-5" : "6+";
}

function openingKind(firstLine: string): string {
  if (firstLine.includes("?")) return "question";
  return /\d/.test(firstLine) ? "number" : "plain";
}

/** Format traits of a post, each a "group:value" key. */
export function traitsOf(post: Post): string[] {
  const caption = post.caption.trim();
  const day = post.postedAt.getDay();
  return [
    `surface:${post.surface}`,
    `caption:${captionKind(caption)}`,
    `hashtags:${hashtagKind((caption.match(/#[\p{L}\p{N}_]+/gu) ?? []).length)}`,
    `day:${day === 0 || day === 6 ? "weekend" : "weekday"}`,
    `opening:${openingKind(caption.split("\n")[0]!)}`,
  ];
}

function group(rows: PostVirality[], keys: (r: PostVirality) => string[]): Map<string, PostVirality[]> {
  const groups = new Map<string, PostVirality[]>();
  for (const r of rows) for (const k of keys(r)) groups.set(k, [...(groups.get(k) ?? []), r]);
  return groups;
}

export function headline(post: Post): string {
  const first = post.caption.split("\n")[0]!.trim();
  return first.length > 60 ? `${first.slice(0, 57)}…` : first || "(без подписи)";
}

const x = (n: number): string => `×${n.toFixed(1)}`;
const dateRu = (d: Date): string => d.toLocaleString("ru-RU", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });

export type Findings = Omit<ViralityReport, "recommendations">;

/** The best example of each lift, one per lift, no repeats. */
function firstExamples(groups: Lift[]): PostRef[] {
  const seen = new Set<string>();
  return groups.flatMap((g) => g.examples.slice(0, 1)).filter((r) => !seen.has(r.id) && seen.add(r.id));
}

function hotStreakTips(report: Findings, labels: Map<string, string>): Tip[] {
  return report.hotStreak.slice(0, 2).map((hot) => {
    const about = hot.topics.length ? ` на ту же тему (${hot.topics.slice(0, 3).map((k) => labels.get(k) ?? k).join(", ")})` : "";
    return {
      text: `Горячая серия: «${headline(hot.post)}» набирает ${x(hot.multiple)} к норме. Выпустите продолжение${about} до ${dateRu(hot.followUpBy)}: следующий пост после хита взлетает заметно чаще.`,
      posts: [refOf(hot.post, hot.multiple)],
    };
  });
}

function winnerTips(report: Findings): Tip[] {
  const winners = report.topics.filter((t) => t.lift >= 1.3);
  if (!winners.length) return [];
  const listed = winners.slice(0, 4);
  const list = listed.map((t) => `${t.label} ${x(t.lift)}${t.trend === "rising" ? " ↑" : ""}`).join(", ");
  const stale = winners.filter((t) => t.lastPostedDaysAgo >= 21).slice(0, 2);
  return [
    { text: `Темы, которые у вас работают: ${list}. Держите их в плане.`, posts: firstExamples(listed) },
    ...stale.map((t) => ({ text: `«${t.label}» даёт ${x(t.lift)}, но последний пост был ${t.lastPostedDaysAgo} дн. назад — пора вернуться к теме.`, posts: t.examples })),
  ];
}

function loserTips(report: Findings): Tip[] {
  const losers = report.topics.filter((t) => t.lift <= 0.8 && t.posts >= 3).slice(0, 3);
  if (!losers.length) return [];
  return [{ text: `Проседают: ${losers.map((t) => `${t.label} ${x(t.lift)}`).join(", ")}. Меняйте подачу или снимайте реже.`, posts: firstExamples(losers) }];
}

/** The best and worst option of one trait group, when they differ by 1.3× or more. */
function traitContrast(options: Lift[]): Tip[] {
  const best = options[0];
  const worst = options.at(-1)!;
  // A single option has a ratio of 1, so it never passes.
  if (!best || best.lift / worst.lift < 1.3) return [];
  return [{ text: `${best.label}: ${x(best.lift)} против ${x(worst.lift)} у варианта «${worst.label.toLowerCase()}».`, posts: best.examples }];
}

function traitTips(report: Findings): Tip[] {
  return ["caption:", "hashtags:", "opening:", "surface:"].flatMap((prefix) => traitContrast(report.traits.filter((t) => t.key.startsWith(prefix))));
}

/** The posts with the lowest value of one measure, lowest first. */
function worst(rows: { post: Post; multiple: number | null; value: number }[]): PostRef[] {
  return [...rows]
    .sort((a, b) => a.value - b.value)
    .slice(0, EXAMPLES)
    .map((r) => refOf(r.post, r.multiple));
}

function shareTip(mature: PostVirality[]): Tip[] {
  const rows = mature.flatMap((p) => p.drivers.filter((d) => d.signal === "shares").map((d) => ({ post: p.post, multiple: p.multiple, value: d.value })));
  const shares = median(rows.map((r) => r.value));
  if (shares === null || shares >= TYPICAL_SHARES_PER_LIKE) return [];
  return [{
    text: `Репостов мало: ${(shares * 100).toFixed(1)} на 100 лайков. У вирусных рилсов около 12 — делайте ролики, которые хочется отправить другу (место, куда стоит поехать; лайфхак; «отправь тому, с кем…»).`,
    posts: worst(rows),
  }];
}

function skipTip(mature: PostVirality[]): Tip[] {
  const rows = mature.flatMap((p) => (p.insights.skipRate === undefined ? [] : [{ post: p.post, multiple: p.multiple, value: -p.insights.skipRate }]));
  const skip = median(rows.map((r) => -r.value));
  if (skip === null || skip <= THRESHOLDS.skipBroken) return [];
  return [{ text: `Первые 3 секунды теряют ${(skip * 100).toFixed(0)}% зрителей. Начинайте с самого сильного кадра, а не с подводки.`, posts: worst(rows) }];
}

function secondLifeTips(report: Findings): Tip[] {
  return report.secondLife.slice(0, 2).map((p) => ({
    text: `Второй шанс: «${headline(p.post)}» (${x(p.multiple!)}, ${Math.round(p.ageHours / 24)} дн. назад) — перемонтируйте с новым началом и выложите снова.`,
    posts: [refOf(p.post, p.multiple)],
  }));
}

export function recommend(report: Findings, labels: Map<string, string>): Tip[] {
  const mature = report.posts.filter((p) => p.mature);
  return [
    ...hotStreakTips(report, labels),
    ...winnerTips(report),
    ...loserTips(report),
    ...traitTips(report),
    ...shareTip(mature),
    ...skipTip(mature),
    ...secondLifeTips(report),
  ];
}

/** Posts of the last two weeks at 3× normal or more, biggest first: follow each up within 48 hours. */
function hotStreakOf(posts: PostVirality[], now: Date): HotPost[] {
  return posts
    .filter((p) => ageHours(p.post, now) <= HOT_DAYS * 24 && (reachMultiple(p) ?? 0) >= HOT_X)
    .map((p) => ({ post: p.post, multiple: reachMultiple(p)!, followUpBy: new Date(now.getTime() + MATURE_HOURS * HOUR_MS), topics: p.topics }))
    .sort((a, b) => b.multiple - a.multiple);
}

/** Breakouts older than 60 days, worth remaking. */
function secondLifeOf(rated: PostVirality[]): PostVirality[] {
  return rated.filter((p) => p.ageHours >= SECOND_LIFE_DAYS * 24 && p.multiple! >= BREAKOUT_X).sort((a, b) => b.multiple! - a.multiple!);
}

export function analyze(input: AnalyzeInput): ViralityReport {
  const { now } = input;
  const topicIndex = indexTopics(input.posts.map((p) => ({ id: p.id, caption: p.caption })));
  const posts = scorePosts(input, topicIndex.byPost);
  const rated = posts.filter((p) => p.mature && p.multiple !== null);
  const findings: Findings = {
    generatedAt: now,
    normals: normals(input.posts, input.insights, now),
    breakoutRate: rated.length ? rated.filter((p) => p.breakout).length / rated.length : null,
    posts: [...posts].sort((a, b) => b.score - a.score),
    topics: lifts(group(rated, (r) => r.topics), (k) => topicIndex.labels.get(k) ?? k, now, 2),
    traits: lifts(group(rated, (r) => traitsOf(r.post)), (k) => TRAIT_LABELS[k] ?? k, now, 2),
    hotStreak: hotStreakOf(posts, now),
    secondLife: secondLifeOf(rated),
  };
  return { ...findings, recommendations: recommend(findings, topicIndex.labels) };
}

/** A request for the ig-viral skill: find what is working now in the niche, seeded with the account's own topics. */
export function nicheBrief(report: ViralityReport, bio: string): string {
  const winners = report.topics.filter((t) => t.lift >= 1).slice(0, 6);
  const others = report.topics.filter((t) => t.lift < 1).slice(0, 4);
  return [
    "Найди, что вирусится в моей нише прямо сейчас (последние 30 дней), и собери swipe-файл.",
    bio.trim() ? `О профиле: ${bio.trim().replace(/\n/g, " / ")}` : "",
    winners.length ? `Мои темы, которые работают лучше нормы: ${winners.map((t) => `${t.label} (${x(t.lift)}, ${t.posts} постов)`).join("; ")}.` : "",
    others.length ? `Темы ниже нормы: ${others.map((t) => `${t.label} (${x(t.lift)})`).join("; ")}.` : "",
    "Для каждой рабочей темы найди 3–5 рилсов других авторов с кратным превышением их собственной нормы, назови формулу хука и формат.",
    "В конце: 5 идей рилсов для меня на стыке моих сильных тем и того, что растёт в нише. Только формулы, не чужие сценарии.",
  ]
    .filter(Boolean)
    .join("\n");
}
