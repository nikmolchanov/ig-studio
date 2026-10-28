import { describe, expect, it } from "vitest";
import { accountTrials, publishedMediaIds } from "../src/domain/trials.ts";
import type { Post, PostInsights } from "../src/domain/types.ts";

const post = (id: string, day: number, over: Partial<Post> = {}): Post => ({
  id,
  caption: `Reel ${id}`,
  kind: "VIDEO",
  surface: "REELS",
  mediaUrl: null,
  thumbnailUrl: null,
  permalink: `https://instagram.com/reel/${id}`,
  postedAt: new Date(Date.UTC(2026, 9, day)),
  likes: 10,
  comments: 0,
  ...over,
});

describe("accountTrials", () => {
  const posts = [
    post("trial", 20, { sharedToFeed: false }),
    post("graduated", 22, { sharedToFeed: true }),
    post("ordinary", 21, { sharedToFeed: true }),
    post("feed", 23, { surface: "FEED", kind: "IMAGE", sharedToFeed: false }),
    post("old-trial", 10, { sharedToFeed: false }),
  ];
  const insights: Record<string, PostInsights> = {
    trial: { views: 400 },
    graduated: { views: 3000 },
    ordinary: { views: 1000 },
    feed: { views: 1000 },
    "old-trial": { views: 100 },
  };

  it("lists reels kept from followers as trials, and our own trial reels that reached followers as graduated, newest first", () => {
    const rows = accountTrials(posts, insights, new Set(["graduated"]));
    expect(rows.map((r) => [r.post.id, r.status, r.ours])).toEqual([
      ["graduated", "graduated", true],
      ["trial", "trial", false],
      ["old-trial", "trial", false],
    ]);
  });

  it("measures each against the account's median views", () => {
    const rows = accountTrials(posts, insights, new Set());
    expect(Object.fromEntries(rows.map((r) => [r.post.id, r.multiple]))).toEqual({ trial: 0.4, "old-trial": 0.1 });
    expect(rows[0]!.insights).toEqual({ views: 400 });
  });

  it("ignores reels whose feed sharing Instagram did not report", () => {
    expect(accountTrials([post("x", 1)], {}, new Set())).toEqual([]);
  });
});

describe("publishedMediaIds", () => {
  it("takes media ids only from posts that were published", () => {
    const base = { request: { kind: "image" as const, imageUrl: "https://x", caption: "" }, dueAt: new Date(0) };
    expect(
      publishedMediaIds([
        { ...base, id: 1, state: { status: "published", mediaId: "m1", publishedAt: new Date(0) } },
        { ...base, id: 2, state: { status: "failed", error: "x", containerId: "c2" } },
        { ...base, id: 3, state: { status: "scheduled" } },
      ]),
    ).toEqual(new Set(["m1"]));
  });
});
