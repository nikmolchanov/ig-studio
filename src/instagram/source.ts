import type { Comment, DailyValue, Post, PostInsights, Profile, PublishRequest } from "../domain/types.ts";

export type AccountMetric = "follower_count" | "reach";

/** Everything the app needs from Instagram. GraphSource talks to the API, DemoSource fakes it. */
export interface InstagramSource {
  readonly live: boolean;
  profile(): Promise<Profile>;
  posts(limit: number): Promise<Post[]>;
  postInsights(postId: string): Promise<PostInsights>;
  accountDaily(metric: AccountMetric, days: number, now?: Date): Promise<DailyValue[]>;
  comments(postId: string): Promise<Comment[]>;
  reply(commentId: string, text: string): Promise<string>;
  setHidden(commentId: string, hidden: boolean): Promise<void>;
  /**
   * Publishes and returns the new media id. When `containerId` is given the
   * container is reused, so a run interrupted after creating it does not post twice.
   * `onContainer` is called as soon as a new container exists, so the caller can persist it.
   */
  publish(request: PublishRequest, containerId: string | null, onContainer: (id: string) => void): Promise<string>;
}
