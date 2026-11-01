import { expect, it } from "vitest";
import { DemoSource } from "../src/instagram/demo.ts";

// Pins the demo account: its contract is to look the same on every run.
it("produces the same demo account every time", async () => {
  const now = new Date("2026-10-27T12:00:00Z");
  const demo = new DemoSource(now);
  const posts = await demo.posts(36);
  const rows = await Promise.all(
    posts.map(async (p) => [p.id, p.kind, p.surface, p.postedAt.toISOString(), p.likes, p.comments, await demo.postInsights(p.id)]),
  );
  const threads = await Promise.all(["demo-1", "demo-2", "demo-3", "demo-4"].map((id) => demo.comments(id)));
  expect({
    rows,
    reach: await demo.accountDaily("reach", 5, now),
    followers: await demo.accountDaily("follower_count", 5),
    threads: threads.map((t) => t.map((c) => [c.id, c.author, c.text, c.postedAt.toISOString(), c.likes])),
    missing: await demo.postInsights("nope"),
    reachSplit: await demo.accountTotal("reach", "follow_type", new Date("2026-09-27T00:00:00Z"), now),
    followsOneDay: await demo.accountTotal("follows_and_unfollows", "follow_type", new Date("2026-10-26T00:00:00Z"), new Date("2026-10-27T00:00:00Z")),
    ages: await demo.demographics("engaged", "age"),
  }).toMatchSnapshot();
});

it("ignores replies and hiding for comments it does not know", async () => {
  const demo = new DemoSource(new Date("2026-10-27T12:00:00Z"));
  expect(await demo.reply("nope-c1", "x")).toMatch(/^demo-reply-/);
  await demo.setHidden("nope-c1", true);
  await demo.comments("demo-1");
  await demo.setHidden("demo-1-c99", true);
  expect((await demo.comments("demo-1")).every((c) => !c.hidden)).toBe(true);
});

it("resumes from a container without creating another", async () => {
  const demo = new DemoSource(new Date("2026-10-27T12:00:00Z"));
  const created: string[] = [];
  await demo.publish({ kind: "image", imageUrl: "https://x", caption: "" }, "old", (c) => created.push(c));
  expect(created).toEqual([]);
});

it("gives a post id without digits a three-comment thread", async () => {
  expect(await new DemoSource(new Date("2026-10-27T12:00:00Z")).comments("x")).toHaveLength(3);
});

it("sums the same account totals every time", async () => {
  const demo = new DemoSource(new Date("2026-10-27T12:00:00Z"));
  const [since, until] = [new Date("2026-09-27T00:00:00Z"), new Date("2026-10-27T00:00:00Z")];
  expect(await Promise.all((["reach", "profile_views", "website_clicks"] as const).map((m) => demo.accountSum(m, since, until)))).toEqual([32816, 1461, 110]);
  expect(await demo.accountSum("profile_views", new Date("2026-10-26T00:00:00Z"), until)).toBe(55);
});
