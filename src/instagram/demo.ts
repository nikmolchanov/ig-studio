// Deterministic fake account, used when no access token is configured.
import type { Comment, DailyValue, Post, PostInsights, Profile, PublishRequest } from "../domain/types.ts";
import type { AccountMetric, InstagramSource } from "./source.ts";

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

/** Small seeded generator so the demo looks the same on every run. */
function seeded(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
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
    // A separate stream, so adding reel metrics left every other demo number as it was.
    const watch = seeded(99);
    this.allPosts = Array.from({ length: POST_COUNT }, (_, i) => {
      const id = `demo-${i + 1}`;
      const reel = i % 3 !== 2;
      const hour = [9, 12, 18, 20][i % 4]!;
      const day = new Date(now.getTime() - (i * 2 + 1) * DAY_MS);
      day.setHours(hour, 0, 0, 0);
      const reach = Math.round(800 + rand() * 6000 * (reel ? 1.6 : 1));
      this.insights.set(id, {
        reach,
        views: reel ? Math.round(reach * (1.2 + rand())) : undefined,
        saved: Math.round(reach * 0.02 * rand()),
        shares: Math.round(reach * 0.01 * rand()),
        ...(reel ? { skipRate: Math.round((0.35 + watch() * 0.45) * 100) / 100, avgWatchMs: Math.round(3000 + watch() * 9000) } : {}),
      });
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
