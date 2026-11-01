import type { Thread } from "../domain/inbox.ts";
import type { Audience, Breakdown, Comment, DailyValue, DemographicKey, Post, PostInsights, Profile, PublishRequest, Surface } from "../domain/types.ts";

export type AccountMetric = "follower_count" | "reach";

export interface IncomingMessage {
  id: string;
  userId: string;
  text: string;
  at: Date;
}
/** Account totals Instagram splits by a breakdown; follows_and_unfollows gives FOLLOWER = follows, NON_FOLLOWER = unfollows. */
export type TotalMetric = "reach" | "follows_and_unfollows" | "profile_links_taps";
export type TotalBreakdown = "follow_type" | "media_product_type" | "contact_button_type";
/** Account totals taken whole: accounts reached, profile visits, taps on the link in the bio. */
export type SumMetric = "reach" | "profile_views" | "website_clicks" | "views";

/** Everything the app needs from Instagram. GraphSource talks to the API, DemoSource fakes it. */
export interface InstagramSource {
  readonly live: boolean;
  profile(): Promise<Profile>;
  posts(limit: number): Promise<Post[]>;
  /** Reels also get skip rate and watch time, feed posts follows and profile visits, when Instagram has them. */
  postInsights(postId: string, surface?: Surface): Promise<PostInsights>;
  accountDaily(metric: AccountMetric, days: number, now?: Date): Promise<DailyValue[]>;
  /** One account total between two moments (at most 30 days apart), split by `breakdown`. */
  accountTotal(metric: TotalMetric, breakdown: TotalBreakdown, since: Date, until: Date): Promise<Breakdown>;
  /** One account total between two moments (at most 30 days apart), not split. */
  accountSum(metric: SumMetric, since: Date, until: Date): Promise<number>;
  /** This month's age, gender, country or city split of one audience. Instagram needs 100+ followers. */
  demographics(audience: Audience, key: DemographicKey): Promise<Breakdown>;
  comments(postId: string): Promise<Comment[]>;
  reply(commentId: string, text: string): Promise<string>;
  setHidden(commentId: string, hidden: boolean): Promise<void>;
  /**
   * Publishes and returns the new media id. When `containerId` is given the
   * container is reused, so a run interrupted after creating it does not post twice.
   * `onContainer` is called as soon as a new container exists, so the caller can persist it.
   */
  publish(request: PublishRequest, containerId: string | null, onContainer: (id: string) => void): Promise<string>;
  /** Writes to a commenter in Direct as a private reply to their comment; returns their Direct id. */
  sendPrivateReply(commentId: string, text: string): Promise<string>;
  sendMessage(userId: string, text: string): Promise<void>;
  /** The latest conversations in Direct, each with its last messages; `ownId` marks the account's own. */
  conversations(ownId: string): Promise<Thread[]>;
  /** Messages people wrote to the account from `since` on; `ownId` is the account's own id, whose messages are left out. */
  incomingMessages(ownId: string, since: Date): Promise<IncomingMessage[]>;
  /** Whether the person follows the account; null when Instagram does not say. */
  followsMe(userId: string): Promise<boolean | null>;
}
