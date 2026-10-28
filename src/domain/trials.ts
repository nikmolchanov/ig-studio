// Trial reels on the account. Instagram has no trial field, but a trial reel not yet shown to
// followers is a reel with is_shared_to_feed = false; ours we also know by the media id we published.
import { rankPosts } from "./metrics.ts";
import type { Post, PostInsights, ScheduledPost } from "./types.ts";

export type TrialStatus = "trial" | "graduated";

export interface AccountTrial {
  post: Post;
  insights: PostInsights;
  /** Views (else reach, else likes) over the median of all the given posts. */
  multiple: number | null;
  /** trial: still only non-followers see it; graduated: one of ours that reached followers. */
  status: TrialStatus;
  /** Published by this app, rather than by another tool or by hand. */
  ours: boolean;
}

function statusOf(post: Post, ours: boolean): TrialStatus | null {
  if (post.surface !== "REELS" || post.sharedToFeed === undefined) return null;
  if (!post.sharedToFeed) return "trial";
  return ours ? "graduated" : null;
}

export function accountTrials(posts: Post[], insightsById: Record<string, PostInsights>, ourTrialIds: Set<string>): AccountTrial[] {
  return rankPosts(posts, insightsById)
    .flatMap((r) => {
      const ours = ourTrialIds.has(r.post.id);
      const status = statusOf(r.post, ours);
      return status ? [{ post: r.post, insights: r.insights, multiple: r.multiple, status, ours }] : [];
    })
    .sort((a, b) => b.post.postedAt.getTime() - a.post.postedAt.getTime());
}

/** Media ids of the scheduled posts that made it to Instagram. */
export function publishedMediaIds(posts: ScheduledPost[]): Set<string> {
  return new Set(posts.flatMap((p) => (p.state.status === "published" ? [p.state.mediaId] : [])));
}
