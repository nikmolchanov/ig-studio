// Domain model. Values here are already parsed and trusted (see GLOSSARY.md).

export type MediaKind = "IMAGE" | "VIDEO" | "CAROUSEL_ALBUM";
export type Surface = "FEED" | "REELS" | "STORY" | "AD";

export interface Profile {
  id: string;
  username: string;
  name: string;
  accountType: string;
  pictureUrl: string | null;
  biography: string;
  website: string | null;
  followers: number;
  follows: number;
  mediaCount: number;
}

export interface Post {
  id: string;
  caption: string;
  kind: MediaKind;
  surface: Surface;
  mediaUrl: string | null;
  thumbnailUrl: string | null;
  permalink: string;
  postedAt: Date;
  likes: number;
  comments: number;
  /**
   * Whether a reel reached followers' feed. False for a trial reel that has not been shown
   * to followers; absent when Instagram did not say (feed posts, demo data).
   */
  sharedToFeed?: boolean;
}

/** Per-post metrics from the insights endpoint. A metric Instagram did not return is absent. */
export interface PostInsights {
  reach?: number;
  views?: number;
  saved?: number;
  shares?: number;
  totalInteractions?: number;
  /** Reels only, and often absent (Meta marks it "in development"): share of views skipped in the first 3 s, 0..1. */
  skipRate?: number;
  /** Reels only, often absent: average watch time. */
  avgWatchMs?: number;
  /** Reels only: time the reel was played in total, replays included. */
  totalWatchMs?: number;
  /** Feed posts only: accounts that followed from this post. */
  follows?: number;
  /** Feed posts only: profile visits from this post. */
  profileVisits?: number;
}

/** An account total split by one dimension, e.g. reach by FOLLOWER / NON_FOLLOWER. */
export type Breakdown = Record<string, number>;

/** Whose demographics: the followers, the accounts that engaged, or the accounts reached. */
export type Audience = "followers" | "engaged" | "reached";
export type DemographicKey = "age" | "gender" | "country" | "city";

/** Views of one post at one moment, recorded by the app while it runs. */
export interface ViewSnapshot {
  postId: string;
  at: Date;
  views: number;
}

export interface Comment {
  id: string;
  postId: string;
  author: string;
  text: string;
  postedAt: Date;
  likes: number;
  hidden: boolean;
  replies: Reply[];
}

export interface Reply {
  id: string;
  author: string;
  text: string;
  postedAt: Date;
}

export interface DailyValue {
  date: string; // YYYY-MM-DD
  value: number;
}

/**
 * What the user asks to publish. Each kind carries exactly the media it needs. `collaborators`: up to
 * three accounts invited as co-authors; once one accepts, the post shows on their profile too.
 * `coverMs`: the reel's frame, in ms from the start, shown as its cover in the grid.
 */
export type PublishRequest =
  | { kind: "image"; imageUrl: string; caption: string; collaborators?: string[] }
  | { kind: "reel"; videoFile: string; caption: string; shareToFeed: boolean; trial: TrialGraduation | null; coverMs?: number; collaborators?: string[] }
  | { kind: "carousel"; items: CarouselItem[]; caption: string; collaborators?: string[] };

/**
 * A trial reel is shown only to non-followers. MANUAL: you decide in the Instagram app whether
 * followers see it; SS_PERFORMANCE: Instagram shows it to followers if it does well.
 * For a trial reel shareToFeed is not sent.
 */
export type TrialGraduation = "MANUAL" | "SS_PERFORMANCE";

export type CarouselItem = { kind: "image"; url: string } | { kind: "video"; url: string };

/**
 * A scheduled publication. The state union makes illegal states unwritable:
 * only a published post has a media id, only a failed one has an error.
 */
export type ScheduleState =
  | { status: "scheduled" }
  | { status: "publishing"; containerId: string | null }
  | { status: "published"; mediaId: string; publishedAt: Date }
  | { status: "failed"; error: string; containerId: string | null };

export interface ScheduledPost {
  id: number;
  request: PublishRequest;
  dueAt: Date;
  state: ScheduleState;
}

export const SKILL_IDS = [
  "ig-reel",
  "ig-caption",
  "ig-carousel",
  "ig-story",
  "ig-plan",
  "ig-audit",
  "ig-profile",
  "ig-reply",
  "ig-comment",
  "ig-dm",
  "ig-repurpose",
  "ig-viral",
  "ig-human",
] as const;

export type SkillId = (typeof SKILL_IDS)[number];
