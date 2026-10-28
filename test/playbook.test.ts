import { describe, expect, it } from "vitest";
import {
  breakoutChanceForSkip,
  describePlaybook,
  lintCaption,
  lintOpening,
  PLAYBOOK,
  scorePosts,
  scoreReel,
} from "../src/domain/playbook.ts";

describe("breakoutChanceForSkip", () => {
  it("reads the skip-rate band table", () => {
    expect(breakoutChanceForSkip(0.15)).toBe(0.51);
    expect(breakoutChanceForSkip(0.2)).toBe(0.44);
    expect(breakoutChanceForSkip(0.32)).toBe(0.2);
    expect(breakoutChanceForSkip(0.57)).toBe(0.02);
    expect(breakoutChanceForSkip(0.69)).toBe(0.01);
  });
  it("is the lowest band from 70% up", () => {
    expect(breakoutChanceForSkip(0.9)).toBe(0.01);
  });
});

describe("scoreReel", () => {
  const base = { views: 4200, likes: 100, shares: 9, skipRate: 0.31 };

  it("computes the three scorecard numbers", () => {
    const s = scoreReel(base, 1000, null);
    expect(s.skipRate).toBe(0.31);
    expect(s.sharesPer100Likes).toBe(9);
    expect(s.timesNormal).toBe(4.2);
    expect(s.signal).toBe("signal");
  });

  it("calls 5x a breakout and under 3x normal", () => {
    expect(scoreReel({ ...base, views: 5000 }, 1000, null).signal).toBe("breakout");
    expect(scoreReel({ ...base, views: 2999 }, 1000, null).signal).toBe("normal");
  });

  it("leaves numbers out when Instagram did not give them", () => {
    const s = scoreReel({ views: null, likes: 0, shares: null, skipRate: null }, null, null);
    expect(s).toMatchObject({ skipRate: null, sharesPer100Likes: null, timesNormal: null, signal: null, advice: [] });
  });

  it("says the opening is the problem when skip is above 45% or above the account's normal", () => {
    expect(scoreReel({ ...base, skipRate: 0.5 }, 1000, null).advice).toContain("recut-opening");
    expect(scoreReel({ ...base, skipRate: 0.42 }, 1000, 0.4).advice).toContain("recut-opening");
    expect(scoreReel({ ...base, skipRate: 0.45 }, 1000, 0.5).advice).not.toContain("recut-opening");
  });

  it("says the payoff is the problem when the opening holds but few people send it", () => {
    expect(scoreReel({ ...base, shares: 4 }, 1000, null).advice).toContain("make-sendable");
    expect(scoreReel({ ...base, shares: 5 }, 1000, null).advice).not.toContain("make-sendable");
    expect(scoreReel({ ...base, skipRate: 0.5, shares: 1 }, 1000, null).advice).not.toContain("make-sendable");
  });

  it("asks for a follow-up within 48 hours when both numbers are strong or the reel hit 3x", () => {
    expect(scoreReel({ ...base, views: 1000, skipRate: 0.29, shares: 8 }, 1000, null).advice).toEqual(["follow-up-48h"]);
    expect(scoreReel({ ...base, views: 1000, skipRate: 0.3, shares: 8 }, 1000, null).advice).toEqual(["remake"]);
    expect(scoreReel({ ...base, views: 1000, skipRate: 0.36, shares: 8 }, 1000, null).advice).toEqual([]);
    expect(scoreReel({ ...base, views: 3000, skipRate: 0.35 }, 1000, null).advice).toEqual(["follow-up-48h", "remake"]);
  });

  it("puts a reel with skip under 35% on the remake list", () => {
    expect(scoreReel({ ...base, views: 1000, skipRate: 0.34 }, 1000, null).advice).toEqual(["remake"]);
  });
});

describe("lintOpening", () => {
  it("flags a greeting, a long line, and a sales pitch", () => {
    expect(lintOpening("Всем привет! Сегодня расскажу про свет").map((i) => i.code)).toContain("greeting");
    expect(lintOpening("Hey guys, welcome back").map((i) => i.code)).toContain("greeting");
    expect(lintOpening("Приветствую 3 раза").map((i) => i.code)).toContain("greeting");
    expect(lintOpening("Хайп 3 раза").map((i) => i.code)).not.toContain("greeting");
    expect(lintOpening("Hiking 3 days").map((i) => i.code)).not.toContain("greeting");
    expect(lintOpening("Один два три четыре пять шесть семь восемь девять").map((i) => i.code)).toContain("too-long");
    expect(lintOpening("Скидка 50% только сегодня").map((i) => i.code)).toContain("selling");
  });
  it("suggests a number when the line has none, and passes a short specific line", () => {
    expect(lintOpening("Почему твой свет плоский").map((i) => i.code)).toEqual(["no-number"]);
    expect(lintOpening("Свет за 1000 рублей. Смотри.")).toEqual([]);
  });
  it("counts eight words as short enough", () => {
    expect(lintOpening("1 2 3 4 5 6 7 8").map((i) => i.code)).not.toContain("too-long");
  });
});

describe("lintCaption", () => {
  it("flags a blank caption", () => {
    expect(lintCaption("   ").map((i) => i.code)).toEqual(["blank"]);
  });
  it("flags more than five hashtags and none at all", () => {
    expect(lintCaption("3 ошибки\nСохрани это #a #b #c #d #e #f").map((i) => i.code)).toContain("too-many-hashtags");
    expect(lintCaption("3 ошибки\nСохрани это #a #b #c #d #e").map((i) => i.code)).not.toContain("too-many-hashtags");
    expect(lintCaption("3 ошибки\nСохрани это").map((i) => i.code)).toContain("no-hashtags");
  });
  it("wants one ask for save, send or follow, and says comment/link asks do not help", () => {
    expect(lintCaption("3 ошибки #a").map((i) => i.code)).toContain("no-ask");
    expect(lintCaption("3 ошибки\nНапиши в комментариях #a").map((i) => i.code)).toEqual(["weak-ask"]);
    expect(lintCaption("3 ошибки\nSend this to a friend #a")).toEqual([]);
    expect(lintCaption("3 ошибки\nПодпишись на часть 2 #a")).toEqual([]);
  });
  it("suggests a number in the first line", () => {
    expect(lintCaption("Ошибки новичка\nСохрани #a").map((i) => i.code)).toEqual(["no-number-first-line"]);
  });
});

describe("describePlaybook", () => {
  it("summarises every rule for the skills", () => {
    const text = describePlaybook(null);
    expect(text).toContain("Правила вирусных рилсов");
    for (const rule of PLAYBOOK.rules) expect(text).toContain(rule.title);
    expect(text).not.toContain("Full text");
  });
  it("appends the user's own copy of the book when there is one", () => {
    expect(describePlaybook("BOOK TEXT")).toContain("BOOK TEXT");
  });
});

describe("scorePosts", () => {
  const post = (id: string, likes: number) => ({
    id, caption: "", kind: "VIDEO" as const, surface: "REELS" as const, mediaUrl: null, thumbnailUrl: null,
    permalink: "", postedAt: new Date(0), likes, comments: 0,
  });

  it("scores every reel against the account's median views and median skip rate", () => {
    const cards = scorePosts([
      { post: post("a", 100), insights: { views: 1000, shares: 2, skipRate: 0.5 } },
      { post: post("b", 100), insights: { views: 2000, shares: 10, skipRate: 0.4 } },
      { post: post("c", 100), insights: { views: 6000, shares: 3, skipRate: 0.6 } },
    ]);
    expect(cards.b).toMatchObject({ timesNormal: 1, sharesPer100Likes: 10, skipRate: 0.4, signal: "normal" });
    expect(cards.c).toMatchObject({ timesNormal: 3, signal: "signal" });
    expect(cards.c!.advice).toContain("recut-opening"); // 60% is above the account's 50% normal
  });

  it("works without views or skip rates", () => {
    const cards = scorePosts([{ post: post("a", 10), insights: {} }]);
    expect(cards.a).toMatchObject({ timesNormal: null, skipRate: null, sharesPer100Likes: null, advice: [] });
  });
});

describe("scorecard edges", () => {
  const base = { views: 1000, likes: 100, shares: 6, skipRate: 0.31 };
  it("does not call exactly 45% skip a broken opening, nor exactly 35% a remake", () => {
    expect(scoreReel({ ...base, skipRate: 0.45 }, 1000, null).advice).toEqual([]);
    expect(scoreReel({ ...base, skipRate: 0.35 }, 1000, null).advice).toEqual([]);
    expect(scoreReel({ ...base, skipRate: 0.38 }, 1000, 0.38).advice).toEqual([]); // equal to the account's normal is not above it
  });
  it("keeps a zero as a measured zero, not as missing", () => {
    const post = { id: "a", caption: "", kind: "VIDEO" as const, surface: "REELS" as const, mediaUrl: null, thumbnailUrl: null, permalink: "", postedAt: new Date(0), likes: 10, comments: 0 };
    const cards = scorePosts([
      { post, insights: { views: 0, shares: 0, skipRate: 0 } },
      { post: { ...post, id: "b" }, insights: { views: 10, shares: 1, skipRate: 0.5 } },
    ]);
    expect(cards.a).toMatchObject({ timesNormal: 0, sharesPer100Likes: 0, skipRate: 0 });
  });
  it("states the thresholds as percents for the skills", () => {
    expect(describePlaybook(null)).toContain("skip < 40% target, < 30% strong");
  });
});
