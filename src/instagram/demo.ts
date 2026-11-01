// Deterministic fake account, used when no access token is configured.
import type { Thread } from "../domain/inbox.ts";
import type { Audience, Breakdown, Comment, DailyValue, DemographicKey, Post, PostInsights, Profile, PublishRequest } from "../domain/types.ts";
import type { AccountMetric, IncomingMessage, InstagramSource, SumMetric, TotalBreakdown, TotalMetric } from "./source.ts";

const DAY_MS = 86_400_000;
const POST_COUNT = 36;
const TOPICS = [
  "3 ошибки в первом кадре рилса",
  "Как я снимаю на телефон за 10 минут",
  "Разбор: почему этот хук сработал",
  "Мой сетап для съёмки дома",
  "Что публиковать, когда нет идей",
  "Монтаж в CapCut: 5 приёмов",
];
const COMMENTERS = ["anna.creates", "max_films", "olga.smm", "dima.reels", "kate_design"];
const COMMENT_TEXTS = ["А как вы это сняли?", "Сохранила, спасибо!", "КОД", "Сколько стоит консультация?", "🔥🔥🔥"];
/** Per-day rates of the account totals; a period's total is the rate times its days, give or take 40%. */
const DAILY_TOTALS: Record<string, Breakdown> = {
  "reach:follow_type": { FOLLOWER: 45, NON_FOLLOWER: 820 },
  "reach:media_product_type": { REEL: 760, CAROUSEL_CONTAINER: 70, STORY: 30, POST: 9 },
  "follows_and_unfollows:follow_type": { FOLLOWER: 9, NON_FOLLOWER: 4 },
  "profile_links_taps:contact_button_type": { EMAIL: 0.2, CALL: 0.1 },
};
/** A day's worth of each account sum. */
const DAILY_SUMS: Record<SumMetric, number> = { reach: 900, profile_views: 40, website_clicks: 3, views: 1400 };
/** Demo conversations: who wrote, and each message as [text, hours ago, written by the account]. */
const THREADS: [string, [string, number, boolean][]][] = [
  ["anna.creates", [["Привет! А можно гайд по съёмке?", 30, false], ["Конечно, лови ссылку", 29, true], ["Спасибо, а для iPhone он подходит?", 2, false]]],
  ["max_films", [["Сколько стоит консультация?", 50, false]]],
  ["kate_design", [["Давайте сделаем коллаб?", 6, false], ["С радостью, напишу завтра", 5, true]]],
];
const DEMOGRAPHICS: Record<DemographicKey, Record<Audience, Breakdown>> = {
  age: {
    followers: { "13-17": 1, "18-24": 14, "25-34": 52, "35-44": 21, "45-54": 8, "55-64": 3, "65+": 1 },
    reached: { "13-17": 3, "18-24": 24, "25-34": 41, "35-44": 19, "45-54": 9, "55-64": 3, "65+": 1 },
    engaged: { "13-17": 2, "18-24": 16, "25-34": 44, "35-44": 27, "45-54": 8, "55-64": 2, "65+": 1 },
  },
  gender: {
    followers: { F: 38, M: 60, U: 2 },
    reached: { F: 45, M: 53, U: 2 },
    engaged: { F: 55, M: 43, U: 2 },
  },
  country: {
    followers: { RU: 40, BY: 18, KZ: 9, DE: 6, US: 5, IL: 4 },
    reached: { RU: 31, BY: 9, KZ: 7, DE: 8, US: 12, IN: 9 },
    engaged: { RU: 38, BY: 21, KZ: 8, DE: 7, US: 4, PL: 6 },
  },
  city: {
    followers: { "Moscow, Moscow": 21, "Minsk, Minsk Region": 15, "Saint Petersburg, Saint Petersburg": 9, "Almaty, Almaty": 5, "Berlin, Berlin": 3 },
    reached: { "Moscow, Moscow": 14, "Minsk, Minsk Region": 6, "Saint Petersburg, Saint Petersburg": 7, "Almaty, Almaty": 4, "Delhi, Delhi": 5 },
    engaged: { "Moscow, Moscow": 18, "Minsk, Minsk Region": 24, "Saint Petersburg, Saint Petersburg": 8, "Almaty, Almaty": 4, "Berlin, Berlin": 3 },
  },
};

/** Small seeded generator so the demo looks the same on every run. */
function seeded(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

type Draw = () => number;

/**
 * One post's insights. The draws keep their order (reach, views, saves, shares from `rand`; skip rate
 * before watch time from `watch`; follows before visits from `feed`), so adding metrics moved no demo number.
 */
function demoInsights(reel: boolean, rand: Draw, watch: Draw, feed: Draw): PostInsights {
  const reach = Math.round(800 + rand() * 6000 * (reel ? 1.6 : 1));
  if (reel) {
    const views = Math.round(reach * (1.2 + rand()));
    const skipRate = Math.round((0.35 + watch() * 0.45) * 100) / 100;
    const avgWatchMs = Math.round(3000 + watch() * 9000);
    const [saved, shares] = [Math.round(reach * 0.02 * rand()), Math.round(reach * 0.01 * rand())];
    return { reach, views, saved, shares, skipRate, avgWatchMs, totalWatchMs: avgWatchMs * views };
  }
  const follows = Math.round(reach * 0.004 * feed());
  const [saved, shares] = [Math.round(reach * 0.02 * rand()), Math.round(reach * 0.01 * rand())];
  return { reach, views: undefined, saved, shares, follows, profileVisits: follows + Math.round(reach * 0.02 * feed()) };
}

export class DemoSource implements InstagramSource {
  readonly live = false;
  private readonly now: Date;
  private readonly allPosts: Post[];
  private readonly insights = new Map<string, PostInsights>();
  private readonly threads = new Map<string, Comment[]>();
  private counter = 0;

  constructor(now = new Date()) {
    this.now = now;
    const rand = seeded(42);
    // Separate streams, so adding reel and feed metrics left every other demo number as it was.
    const watch = seeded(99);
    const feed = seeded(123);
    this.allPosts = Array.from({ length: POST_COUNT }, (_, i) => {
      const id = `demo-${i + 1}`;
      const reel = i % 3 !== 2;
      const hour = [9, 12, 18, 20][i % 4]!;
      const day = new Date(now.getTime() - (i * 2 + 1) * DAY_MS);
      day.setHours(hour, 0, 0, 0);
      const insights = demoInsights(reel, rand, watch, feed);
      this.insights.set(id, insights);
      const reach = insights.reach!;
      return {
        id,
        caption: `${TOPICS[i % TOPICS.length]}\n\nСохрани, чтобы не потерять.`,
        kind: reel ? "VIDEO" : "CAROUSEL_ALBUM",
        surface: reel ? "REELS" : "FEED",
        mediaUrl: null,
        thumbnailUrl: null,
        permalink: `https://www.instagram.com/p/${id}/`,
        postedAt: day,
        likes: Math.round(reach * (0.03 + rand() * 0.05)),
        comments: Math.round(reach * 0.004 * rand()) + 2,
        // Every fifth reel is a trial reel that followers have not seen.
        ...(reel ? { sharedToFeed: i % 5 !== 1 } : {}),
      } satisfies Post;
    });
  }

  async profile(): Promise<Profile> {
    return {
      id: "demo",
      username: "demo.creator",
      name: "Демо-аккаунт",
      accountType: "MEDIA_CREATOR",
      pictureUrl: null,
      biography: "Учу снимать рилсы на телефон\nБесплатный гайд ↓",
      website: "https://example.com",
      followers: 12480,
      follows: 312,
      mediaCount: POST_COUNT,
    };
  }

  async posts(limit: number): Promise<Post[]> {
    return this.allPosts.slice(0, limit);
  }

  async postInsights(postId: string): Promise<PostInsights> {
    return this.insights.get(postId) ?? {};
  }

  async accountDaily(metric: AccountMetric, days: number, now = this.now): Promise<DailyValue[]> {
    const rand = seeded(metric === "reach" ? 7 : 11);
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    return Array.from({ length: days }, (_, i) => ({
      date: new Date(today - (days - i) * DAY_MS).toISOString().slice(0, 10),
      value: metric === "reach" ? Math.round(3000 + rand() * 5000) : Math.round(10 + rand() * 40),
    }));
  }

  async accountTotal(metric: TotalMetric, breakdown: TotalBreakdown, since: Date, until: Date): Promise<Breakdown> {
    const key = `${metric}:${breakdown}`;
    const days = Math.max(1, Math.round((until.getTime() - since.getTime()) / DAY_MS));
    const rand = seeded(Math.floor(since.getTime() / DAY_MS) * 31 + key.length);
    const rates = DAILY_TOTALS[key] ?? {};
    return Object.fromEntries(Object.entries(rates).map(([k, rate]) => [k, Math.round(rate * days * (0.6 + rand() * 0.8))]));
  }

  async accountSum(metric: SumMetric, since: Date, until: Date): Promise<number> {
    const days = Math.max(1, Math.round((until.getTime() - since.getTime()) / DAY_MS));
    const rand = seeded(Math.floor(since.getTime() / DAY_MS) * 17 + metric.length);
    return Math.round(DAILY_SUMS[metric] * days * (0.6 + rand() * 0.8));
  }

  async demographics(audience: Audience, key: DemographicKey): Promise<Breakdown> {
    return Object.fromEntries(Object.entries(DEMOGRAPHICS[key][audience]).map(([k, share]) => [k, share * 97]));
  }

  async comments(postId: string): Promise<Comment[]> {
    if (!this.threads.has(postId)) this.threads.set(postId, this.makeThread(postId));
    return this.threads.get(postId)!;
  }

  async reply(commentId: string, text: string): Promise<string> {
    const id = `demo-reply-${++this.counter}`;
    this.findComment(commentId)?.replies.push({ id, author: "demo.creator", text, postedAt: new Date() });
    return id;
  }

  async setHidden(commentId: string, hidden: boolean): Promise<void> {
    const comment = this.findComment(commentId);
    if (comment) comment.hidden = hidden;
  }

  async publish(_request: PublishRequest, containerId: string | null, onContainer: (id: string) => void): Promise<string> {
    if (!containerId) onContainer(`demo-container-${++this.counter}`);
    return `demo-media-${++this.counter}`;
  }

  /** The demo pretends every message reaches its reader. */
  async sendPrivateReply(commentId: string, _text: string): Promise<string> {
    return `demo-user-${commentId}`;
  }

  async sendMessage(_userId: string, _text: string): Promise<void> {}

  async conversations(_ownId: string): Promise<Thread[]> {
    return THREADS.map(([username, messages], t) => ({
      id: `demo-thread-${t + 1}`,
      userId: `demo-user-${username}`,
      username,
      messages: messages.map(([text, hours, mine], i) => ({ id: `demo-message-${t + 1}-${i + 1}`, text, at: new Date(this.now.getTime() - hours * 3_600_000), mine })),
    }));
  }

  /** Nobody writes to the demo account's funnels; replies are simulated on the Funnels tab. */
  async incomingMessages(_ownId: string, _since: Date): Promise<IncomingMessage[]> {
    return [];
  }

  async followsMe(_userId: string): Promise<boolean | null> {
    return true;
  }

  private makeThread(postId: string): Comment[] {
    const n = Number(postId.replace(/\D/g, "")) || 1;
    return COMMENT_TEXTS.slice(0, 2 + (n % 4)).map((text, i) => ({
      id: `${postId}-c${i + 1}`,
      postId,
      author: COMMENTERS[(n + i) % COMMENTERS.length]!,
      text,
      postedAt: new Date(this.now.getTime() - (n * 2 - 1) * DAY_MS + (i + 1) * 3_600_000),
      likes: i,
      hidden: false,
      replies: [],
    }));
  }

  private findComment(commentId: string): Comment | undefined {
    const postId = commentId.replace(/-c\d+$/, "");
    return this.threads.get(postId)?.find((c) => c.id === commentId);
  }
}
