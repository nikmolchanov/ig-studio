import { describe, expect, it } from "vitest";
import { inboxItems, type Thread } from "../src/domain/inbox.ts";
import type { Comment, Post } from "../src/domain/types.ts";

const now = new Date("2026-11-01T12:00:00Z");
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);
const post: Post = { id: "p1", caption: "Salina", kind: "VIDEO", surface: "REELS", mediaUrl: null, thumbnailUrl: null, permalink: "https://instagram.com/reel/p1", postedAt: hoursAgo(50), likes: 3, comments: 2 };
const comment = (id: string, author: string, at: Date, replies: Comment["replies"] = []): Comment => ({ id, postId: "p1", author, text: `${id} text`, postedAt: at, likes: 0, hidden: false, replies });
const thread = (id: string, messages: [string, number, boolean][]): Thread => ({
  id,
  userId: `u-${id}`,
  username: `${id}.name`,
  messages: messages.map(([text, h, mine], i) => ({ id: `${id}-${i}`, text, at: hoursAgo(h), mine })),
});

describe("inboxItems", () => {
  it("puts comments and conversations in one list, newest first", () => {
    const items = inboxItems(
      [{ comment: comment("c1", "anna", hoursAgo(3)), post }, { comment: comment("c2", "max", hoursAgo(30), [{ id: "r", author: "me", text: "спасибо", postedAt: hoursAgo(29) }]), post }],
      [thread("t1", [["привет", 5, false], ["как дела", 1, false]]), thread("t2", [["вопрос", 40, false], ["ответ", 39, true]])],
      "me",
      now,
    );
    expect(items.map((i) => [i.kind, i.id, i.answered])).toEqual([["dm", "t1", false], ["comment", "c1", false], ["comment", "c2", true], ["dm", "t2", true]]);
    expect(items[0]).toMatchObject({ author: "t1.name", text: "как дела", userId: "u-t1", replyUntil: new Date("2026-11-02T11:00:00Z") });
    expect(items[1]).toMatchObject({ author: "anna", text: "c1 text", post: { id: "p1", permalink: "https://instagram.com/reel/p1" }, hidden: false });
  });

  it("puts a conversation's messages in time order, however they come", () => {
    const [item] = inboxItems([], [thread("t", [["второе", 3, false], ["четвёртое", 1, false], ["первое", 4, false], ["третье", 2, true]])], "me", now);
    expect((item as { messages: { text: string }[] }).messages.map((m) => m.text)).toEqual(["первое", "второе", "третье", "четвёртое"]);
    // The window runs from the person's last message, an hour ago.
    expect(item).toMatchObject({ replyUntil: new Date("2026-11-02T11:00:00Z") });
  });

  it("closes the window exactly 24 hours after the person's last message", () => {
    expect(inboxItems([], [thread("t", [["привет", 24, false]])], "me", now)[0]).toMatchObject({ replyUntil: null });
  });

  it("knows when Instagram no longer lets the account answer in Direct", () => {
    const [stale] = inboxItems([], [thread("t", [["привет", 25, false]])], "me", now);
    expect(stale).toMatchObject({ replyUntil: null, answered: false });
    const [mine] = inboxItems([], [thread("t", [["я первый", 2, true]])], "me", now);
    expect(mine).toMatchObject({ replyUntil: null, answered: true });
  });

  it("leaves out the account's own comments and empty conversations, and reads messages in time order", () => {
    const items = inboxItems([{ comment: comment("c", "me", hoursAgo(1)), post }], [thread("empty", []), thread("t", [["позже", 1, false], ["раньше", 2, false]])], "me", now);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ text: "позже" });
    expect((items[0] as { messages: { text: string }[] }).messages.map((m) => m.text)).toEqual(["раньше", "позже"]);
  });
});
