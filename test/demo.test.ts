import { describe, expect, it } from "vitest";
import { DemoSource } from "../src/instagram/demo.ts";

const now = new Date("2026-10-27T12:00:00Z");

describe("DemoSource", () => {
  it("is not live and returns the same account every time", async () => {
    const a = new DemoSource(now);
    const b = new DemoSource(now);
    expect(a.live).toBe(false);
    expect(await a.posts(5)).toEqual(await b.posts(5));
    expect((await a.profile()).followers).toBeGreaterThan(0);
  });

  it("returns posts newest first, all in the past", async () => {
    const posts = await new DemoSource(now).posts(30);
    expect(posts).toHaveLength(30);
    expect(posts.every((p, i) => i === 0 || p.postedAt <= posts[i - 1]!.postedAt)).toBe(true);
    expect(posts[0]!.postedAt.getTime()).toBeLessThan(now.getTime());
  });

  it("gives every post reach and a daily series of the requested length", async () => {
    const demo = new DemoSource(now);
    const [post] = await demo.posts(1);
    expect((await demo.postInsights(post!.id)).reach).toBeGreaterThan(0);
    const days = await demo.accountDaily("follower_count", 14, now);
    expect(days).toHaveLength(14);
    expect(days.at(-1)!.date).toBe("2026-10-26");
  });

  it("keeps a reply and a hidden flag it was given", async () => {
    const demo = new DemoSource(now);
    const [post] = await demo.posts(1);
    const [comment] = await demo.comments(post!.id);
    await demo.reply(comment!.id, "thanks");
    await demo.setHidden(comment!.id, true);
    const [after] = await demo.comments(post!.id);
    expect(after!.hidden).toBe(true);
    expect(after!.replies.at(-1)!.text).toBe("thanks");
  });

  it("publishes by creating a container once and returning a media id", async () => {
    const demo = new DemoSource(now);
    const containers: string[] = [];
    const id = await demo.publish({ kind: "image", imageUrl: "https://x", caption: "" }, null, (c) => containers.push(c));
    expect(id).toMatch(/^demo-media-/);
    expect(containers).toHaveLength(1);
  });
});
