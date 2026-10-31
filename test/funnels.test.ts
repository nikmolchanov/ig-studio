import { describe, expect, it } from "vitest";
import { fill, funnelStats, matches, onComment, onReply, TEMPLATES, type Contact, type FunnelConfig } from "../src/domain/funnels.ts";

const config: FunnelConfig = {
  name: "Гайд",
  keywords: ["гайд", "хочу маршрут"],
  postIds: null,
  publicReplies: ["Отправил в директ!", "Лови в директе, {username}"],
  opening: "Привет, {username}! Ответь любым словом — пришлю гайд.",
  followGate: true,
  notFollowing: "Подпишись на меня и напиши ещё раз.",
  delivery: "Держи: {link}",
  link: "https://example.com/guide",
};

describe("matches", () => {
  it("finds a keyword as a whole word, whatever the case, punctuation or ё", () => {
    expect(matches("Гайд!!", config.keywords)).toBe(true);
    expect(matches("хочу этот маршрут", config.keywords)).toBe(false);
    expect(matches("очень хочу, маршрут скинь", config.keywords)).toBe(true);
    expect(matches("Хочу маршрут 🙏", config.keywords)).toBe(true);
    expect(matches("гайдлайн", config.keywords)).toBe(false);
    expect(matches("ЁЛКА", ["елка"])).toBe(true);
    expect(matches("ёлка", ["Ёлка"])).toBe(true);
  });
  it("matches nothing without keywords or text", () => {
    expect(matches("гайд", [])).toBe(false);
    expect(matches("", ["гайд"])).toBe(false);
    expect(matches("гайд", ["  ", "!!"])).toBe(false);
  });
});

describe("fill", () => {
  it("puts the username and the link into a message", () => {
    expect(fill("Привет, {username}! {link} {link}", { username: "anna", link: "https://x" })).toBe("Привет, anna! https://x https://x");
    expect(fill("Без переменных", { username: "a", link: "" })).toBe("Без переменных");
  });
});

describe("onComment", () => {
  it("answers in public, then opens a conversation in Direct", () => {
    expect(onComment(config, { id: "c1", username: "anna" }, () => 1)).toEqual({
      stage: "dm_sent",
      send: [
        { kind: "public_reply", commentId: "c1", text: "Лови в директе, anna" },
        { kind: "private_reply", commentId: "c1", text: "Привет, anna! Ответь любым словом — пришлю гайд." },
      ],
    });
  });
  it("skips the public answer when there is none", () => {
    expect(onComment({ ...config, publicReplies: [] }, { id: "c1", username: "anna" }, () => 0).send.map((s) => s.kind)).toEqual(["private_reply"]);
  });
});

const contact = (stage: Contact["stage"]): Contact => ({
  id: 1, funnelId: 1, commentId: "c1", postId: "p1", userId: "u1", username: "anna", text: "гайд", stage, events: [], createdAt: new Date(0), updatedAt: new Date(0),
});

describe("onReply", () => {
  it("delivers the link to a follower", () => {
    expect(onReply(config, contact("dm_sent"), true)).toEqual({ stage: "delivered", send: [{ kind: "message", userId: "u1", text: "Держи: https://example.com/guide" }] });
  });
  it("asks someone who does not follow to follow first, then delivers once they do", () => {
    expect(onReply(config, contact("dm_sent"), false)).toEqual({ stage: "awaiting_follow", send: [{ kind: "message", userId: "u1", text: "Подпишись на меня и напиши ещё раз." }] });
    expect(onReply(config, contact("awaiting_follow"), true)?.stage).toBe("delivered");
  });
  it("delivers without asking when the follow check is off or Instagram cannot tell", () => {
    expect(onReply({ ...config, followGate: false }, contact("dm_sent"), false)?.stage).toBe("delivered");
    expect(onReply(config, contact("dm_sent"), null)?.stage).toBe("delivered");
  });
  it("does nothing after delivery or without a Direct id", () => {
    expect(onReply(config, contact("delivered"), true)).toBeNull();
    expect(onReply(config, { ...contact("dm_sent"), userId: null }, true)).toBeNull();
  });
});

describe("funnelStats", () => {
  it("counts each step of the funnel", () => {
    const at = new Date(0);
    const contacts = [
      { ...contact("dm_sent"), events: [{ at, kind: "comment", text: "" }, { at, kind: "dm", text: "" }] },
      { ...contact("awaiting_follow"), events: [{ at, kind: "comment", text: "" }, { at, kind: "dm", text: "" }, { at, kind: "reply", text: "" }] },
      { ...contact("delivered"), events: [{ at, kind: "comment", text: "" }, { at, kind: "dm", text: "" }, { at, kind: "reply", text: "" }, { at, kind: "delivered", text: "" }] },
      { ...contact("dm_sent"), events: [{ at, kind: "comment", text: "" }, { at, kind: "error", text: "" }] },
    ] as Contact[];
    expect(funnelStats(contacts)).toEqual({ caught: 4, messaged: 3, replied: 2, waitingFollow: 1, delivered: 1, conversion: 0.25 });
    expect(funnelStats([])).toEqual({ caught: 0, messaged: 0, replied: 0, waitingFollow: 0, delivered: 0, conversion: null });
  });
});

describe("templates", () => {
  it("are complete funnels a newcomer can start from", () => {
    expect(Object.keys(TEMPLATES).length).toBeGreaterThanOrEqual(2);
    for (const t of Object.values(TEMPLATES)) {
      expect(t.config.keywords.length).toBeGreaterThan(0);
      expect(t.config.opening).not.toContain("{link}");
      expect(t.config.delivery).toContain("{link}");
      expect(t.title.length).toBeGreaterThan(0);
    }
  });
});
