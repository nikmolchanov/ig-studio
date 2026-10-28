import type { PublishRequest, ScheduledPost } from "../domain/types.ts";
import type { InstagramSource } from "../instagram/source.ts";
import type { Store } from "./store.ts";

/**
 * The only writer of publish state. Ticks run one after another, so a post
 * claimed by one tick is never published by another.
 */
export class Scheduler {
  private readonly store: Store;
  private readonly source: () => InstagramSource;
  private interrupted: ScheduledPost[];
  private queue: Promise<void> = Promise.resolve();

  constructor(store: Store, source: () => InstagramSource) {
    this.store = store;
    this.source = source;
    // Anything still "publishing" when the process starts was cut off mid-way.
    this.interrupted = store.inState("publishing");
  }

  schedule(request: PublishRequest, dueAt: Date): number {
    return this.store.insertScheduled(request, dueAt);
  }

  get(id: number): ScheduledPost | null {
    return this.store.scheduled(id);
  }

  list(): ScheduledPost[] {
    return this.store.allScheduled();
  }

  cancel(id: number): boolean {
    return this.store.deleteScheduled(id);
  }

  reschedule(id: number, dueAt: Date): boolean {
    return this.store.reschedule(id, dueAt);
  }

  retry(id: number, dueAt: Date): boolean {
    return this.store.requeueFailed(id, dueAt);
  }

  tick(now = new Date()): Promise<void> {
    this.queue = this.queue.then(() => this.publishDue(now));
    return this.queue;
  }

  private async publishDue(now: Date): Promise<void> {
    const posts = [...this.interrupted, ...this.store.claimDue(now)];
    this.interrupted = [];
    for (const post of posts) await this.publishOne(post, now);
  }

  private async publishOne(post: ScheduledPost, now: Date): Promise<void> {
    const containerId = post.state.status === "publishing" ? post.state.containerId : null;
    try {
      const mediaId = await this.source().publish(post.request, containerId, (c) => this.store.setContainer(post.id, c));
      this.store.markPublished(post.id, mediaId, now);
    } catch (e) {
      this.store.markFailed(post.id, e instanceof Error ? e.message : String(e));
    }
  }
}
